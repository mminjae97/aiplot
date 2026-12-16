"""Backup databases (§11): a copy of the database cut down to one work, and the same copy taken
back in as a new work under fresh ids. Generic over the schema: tables, keys and references
come from SQLite's own catalog, so new migrations need nothing here."""

import re
import sqlite3
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path

from aiplot.db.connection import connect, transaction

# Shared or per-install tables a backup never carries: the technique catalog is loaded at every
# start, snapshots are whole-database copies holding other works (user decision, 2026-12-16).
SKIPPED = frozenset({"technique_card", "technique_tag", "technique_relation", "snapshot"})


@dataclass(frozen=True)
class Table:
    name: str
    columns: tuple[str, ...]
    text_columns: tuple[str, ...]
    # The single-column primary key named id, and its declared type (TEXT or INTEGER).
    id_type: str | None


def work_tables(conn: sqlite3.Connection, schema: str = "main") -> list[Table]:
    """The tables a work's rows live in, in creation order; virtual tables (the card name
    index, which card triggers keep) and their shadow tables left out."""
    rows = conn.execute(
        f"SELECT name, sql FROM {schema}.sqlite_master WHERE type = 'table' ORDER BY rowid"
    ).fetchall()
    virtual = [r["name"] for r in rows if str(r["sql"]).upper().startswith("CREATE VIRTUAL")]
    found: list[Table] = []
    for row in rows:
        name = row["name"]
        if (
            name in SKIPPED
            or name.startswith("sqlite_")
            or any(name == v or name.startswith(f"{v}_") for v in virtual)
        ):
            continue
        info = conn.execute(f'PRAGMA {schema}.table_info("{name}")').fetchall()
        keys = [c for c in info if c["pk"]]
        id_type = None
        if len(keys) == 1 and keys[0]["name"] == "id":
            id_type = str(keys[0]["type"]).upper()
        found.append(
            Table(
                name=name,
                columns=tuple(c["name"] for c in info),
                text_columns=tuple(c["name"] for c in info if str(c["type"]).upper() == "TEXT"),
                id_type=id_type,
            )
        )
    return found


def keep_only(path: Path, work_id: str) -> tuple[int, list[str]]:
    """Cuts a copy of the database down to one work: the others go by their cascades, and so do
    the snapshot rows and the technique catalog; then the file is compacted to one file.
    Returns its data version (user_version) and the work's cover paths."""
    conn = connect(path)
    try:
        with transaction(conn):
            conn.execute("DELETE FROM work WHERE id <> ?", (work_id,))
            for table in sorted(SKIPPED):
                conn.execute(f'DELETE FROM "{table}"')
        conn.execute("PRAGMA journal_mode = DELETE")
        conn.execute("VACUUM")
        version = int(conn.execute("PRAGMA user_version").fetchone()[0])
        return version, cover_paths(conn, work_id)
    finally:
        conn.close()


def the_work(conn: sqlite3.Connection) -> tuple[str, str] | None:
    """(id, title) of a backup database's one work; None unless it holds exactly one."""
    rows = conn.execute("SELECT id, title FROM work").fetchall()
    return (rows[0]["id"], rows[0]["title"]) if len(rows) == 1 else None


def cover_paths(conn: sqlite3.Connection, work_id: str) -> list[str]:
    return [
        row[0] for row in conn.execute("SELECT path FROM work_cover WHERE work_id = ?", (work_id,))
    ]


def all_cover_paths(conn: sqlite3.Connection) -> list[str]:
    """Every cover row's path, whatever work it names."""
    return [row[0] for row in conn.execute("SELECT path FROM work_cover")]


def foreign_key_violations(conn: sqlite3.Connection) -> int:
    """Rows whose reference finds nothing in this database."""
    return len(conn.execute("PRAGMA foreign_key_check").fetchall())


def text_ids(conn: sqlite3.Connection) -> set[str]:
    """Every text id the database holds (work, cards, milestones, plans, chapters…)."""
    found: set[str] = set()
    for table in work_tables(conn):
        if table.id_type == "TEXT":
            found.update(row[0] for row in conn.execute(f'SELECT id FROM "{table.name}"'))
    return found


def rewrite_text(conn: sqlite3.Connection, rewrite: Callable[[str], str]) -> None:
    """Every text value of every work table passed through rewrite (ids inside JSON, paths and
    references too). Keys change under their references, so foreign keys are off meanwhile."""
    conn.execute("PRAGMA foreign_keys = OFF")
    try:
        with transaction(conn):
            for table in work_tables(conn):
                if not table.text_columns:
                    continue
                columns = ", ".join(f'"{c}"' for c in table.text_columns)
                rows = conn.execute(f'SELECT rowid, {columns} FROM "{table.name}"').fetchall()
                sets = ", ".join(f'"{c}" = ?' for c in table.text_columns)
                for row in rows:
                    old = [row[c] for c in table.text_columns]
                    new = [rewrite(v) if isinstance(v, str) else v for v in old]
                    if new != old:
                        conn.execute(
                            f'UPDATE "{table.name}" SET {sets} WHERE rowid = ?', (*new, row[0])
                        )
    finally:
        conn.execute("PRAGMA foreign_keys = ON")


def integer_tables(conn: sqlite3.Connection) -> list[str]:
    return [t.name for t in work_tables(conn) if t.id_type == "INTEGER"]


def max_id(conn: sqlite3.Connection, table: str) -> int:
    row = conn.execute(f'SELECT coalesce(max(id), 0) FROM "{table}"').fetchone()
    return int(row[0])


def shift_integer_ids(conn: sqlite3.Connection, offsets: dict[str, int]) -> None:
    """Integer ids moved past the ones already taken, and every reference to them with them."""
    conn.execute("PRAGMA foreign_keys = OFF")
    try:
        with transaction(conn):
            references = [
                (table.name, ref["from"], ref["table"])
                for table in work_tables(conn)
                for ref in conn.execute(f'PRAGMA foreign_key_list("{table.name}")').fetchall()
                if ref["table"] in offsets and ref["to"] == "id"
            ]
            for table, offset in offsets.items():
                # Through the negatives, so no id meets one not moved yet.
                conn.execute(f'UPDATE "{table}" SET id = -id')
                conn.execute(f'UPDATE "{table}" SET id = -id + ?', (offset,))
            for table, column, target in references:
                conn.execute(
                    f'UPDATE "{table}" SET "{column}" = "{column}" + ? '
                    f'WHERE "{column}" IS NOT NULL',
                    (offsets[target],),
                )
    finally:
        conn.execute("PRAGMA foreign_keys = ON")


def set_work(conn: sqlite3.Connection, work_id: str, title: str, now: str) -> None:
    conn.execute("UPDATE work SET title = ?, updated_at = ? WHERE id = ?", (title, now, work_id))


def settle(conn: sqlite3.Connection) -> None:
    """One file again (no write-ahead log), ready to attach."""
    conn.execute("PRAGMA journal_mode = DELETE")


def copy_in(conn: sqlite3.Connection) -> None:
    """Every work row of the prepared backup database into this one, in the caller's
    transaction. Foreign keys are checked at its commit, so table order does not matter (the
    work and its cover point at each other)."""
    conn.execute("PRAGMA defer_foreign_keys = ON")
    for table in work_tables(conn):
        columns = ", ".join(f'"{c}"' for c in table.columns)
        conn.execute(
            f'INSERT INTO main."{table.name}" ({columns}) '
            f'SELECT {columns} FROM backup."{table.name}"'
        )


def attach(conn: sqlite3.Connection, source: Path) -> None:
    conn.execute("ATTACH DATABASE ? AS backup", (str(source),))


def detach(conn: sqlite3.Connection) -> None:
    conn.execute("DETACH DATABASE backup")


def card_ids(conn: sqlite3.Connection, work_id: str) -> set[str]:
    return {row[0] for row in conn.execute("SELECT id FROM card WHERE work_id = ?", (work_id,))}


# A prefixed id (§5: w_, c_, pl_, ch_, b_, wr_, ms_, fs_, wl_, cv_…) standing on its own.
ID_TOKEN = re.compile(r"(?<![0-9A-Za-z_])[a-z]{1,3}_[0-9A-Za-z]+(?![0-9A-Za-z_])")
