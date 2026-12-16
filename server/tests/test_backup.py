"""백업 생성 and 가져오기 (§11, §16, §19 backup round-trip): a work in one .aiplot zip (its rows and
cover images, the app and data versions; no snapshots, no other works), taken back in as a new
work "{title} (가져옴)" under fresh ids; an older backup is migrated, a newer one refused."""

# Fixtures imported from other test modules (conn, client, llm, plan, written) are redefined as
# test parameters by name; that is how pytest passes them.
# ruff: noqa: F811

import json
import os
import sqlite3
import zipfile
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from aiplot.db import backups as backups_db
from aiplot.db.connection import connect
from aiplot.db.migrate import discover, migrate
from aiplot.services import backup
from tests.test_covers_api import IMAGE, WEBP
from tests.test_direction_roles import conn  # noqa: F401
from tests.test_manuscript import chapters, write
from tests.test_plan_scenes_api import plan  # noqa: F401
from tests.test_plans_api import AUTH, client, error, llm  # noqa: F401
from tests.test_writing import written  # noqa: F401


def make(client: TestClient, path: Path, work_id: str = "w_01") -> Any:
    return client.post(f"/api/v1/works/{work_id}/backup", headers=AUTH, json={"path": str(path)})


def take(client: TestClient, path: Path | str) -> Any:
    return client.post("/api/v1/backups/import", headers=AUTH, json={"path": str(path)})


def counts(conn: sqlite3.Connection) -> dict[str, int]:
    return {
        table.name: int(conn.execute(f'SELECT count(*) FROM "{table.name}"').fetchone()[0])
        for table in backups_db.work_tables(conn)
    }


def text_of(client: TestClient, chapter_id: str) -> list[str | None]:
    found = client.get(f"/api/v1/chapters/{chapter_id}", headers=AUTH).json()
    return [beat["text"] for beat in found["beats"]]


def relations(conn: sqlite3.Connection, work_id: str) -> list[tuple[str, str, str]]:
    rows = conn.execute(
        "SELECT a.name, b.name, r.relation FROM char_relation AS r "
        "JOIN card AS a ON a.id = r.from_id JOIN card AS b ON b.id = r.to_id "
        "WHERE a.work_id = ? ORDER BY 1, 2",
        (work_id,),
    ).fetchall()
    return [tuple(row) for row in rows]


@pytest.fixture
def full(
    client: TestClient, conn: sqlite3.Connection, written: list[dict[str, Any]], tmp_path: Path
) -> list[dict[str, Any]]:
    """The work written in part (texts, a checked version with a warning and a state record)
    and dressed in an uploaded cover."""
    beats = written[0]["beats"]
    write(conn, beats[0]["id"], 1, "테오는 배에서 내렸다.")
    write(conn, beats[0]["id"], 2, "테오는 부두에 섰다.")
    write(conn, beats[1]["id"], 1, "안개가 짙었다.")
    version = conn.execute(
        "SELECT id FROM beat_version WHERE beat_id = ? AND version = 2", (beats[0]["id"],)
    ).fetchone()[0]
    conn.execute(
        "INSERT INTO warning (id, version_id, card_id, kind, sentence, reason) "
        "VALUES ('wr_1', ?, 'c_teo', 'appearance', 1, '머리색')",
        (version,),
    )
    conn.execute(
        "INSERT INTO state_record (beat_id, card_id, key, value) "
        "VALUES (?, 'c_teo', 'location', '{\"region_id\": \"c_port\"}')",
        (beats[0]["id"],),
    )
    cover = client.post("/api/v1/works/w_01/covers", headers=WEBP, content=IMAGE).json()
    response = client.patch("/api/v1/works/w_01", headers=AUTH, json={"cover_id": cover["id"]})
    assert response.status_code == 200, response.json()
    # A snapshot of the work: never in its backup.
    conn.execute(
        "INSERT INTO snapshot (work_id, stage, path, created_at) "
        "VALUES ('w_01', 1, 'w_01-s1.db', '2026-11-10T00:00:00Z')"
    )
    return written


def test_a_backup_round_trip_makes_the_same_work_anew(
    client: TestClient, conn: sqlite3.Connection, full: list[dict[str, Any]], tmp_path: Path
) -> None:
    before = counts(conn)
    file = tmp_path / "책_2026-12-16.aiplot"
    response = make(client, file)
    assert response.status_code == 200, response.json()
    assert response.json() == {"path": str(file), "bytes": file.stat().st_size}

    response = take(client, file)
    assert response.status_code == 201, response.json()
    work = response.json()
    new = work["id"]
    assert new != "w_01" and new.startswith("w_")
    assert work["title"] == "책 (가져옴)"
    assert (work["stage"], work["locked_stage"]) == (3, 2)
    # Every row again, none shared: each table holds twice what it did (snapshots excepted).
    after = counts(conn)
    assert {t: n for t, n in after.items() if t != "snapshot"} == {
        t: 2 * n for t, n in before.items() if t != "snapshot"
    }
    old_cards = {row[0] for row in conn.execute("SELECT id FROM card WHERE work_id = 'w_01'")}
    new_rows = conn.execute(
        "SELECT id, data, evidence FROM card WHERE work_id = ?", (new,)
    ).fetchall()
    assert len(new_rows) == len(old_cards)
    for row in new_rows:
        assert row["id"] not in old_cards
        assert not any(old in (row["data"] or "") for old in old_cards)
    # References follow their cards.
    assert relations(conn, new) == relations(conn, "w_01")
    # The manuscript, warnings and the reader's chapters as they were.
    old_chapters, new_chapters = chapters(client), chapters(client, new)
    assert [c["number"] for c in new_chapters] == [c["number"] for c in old_chapters]
    for old, fresh in zip(old_chapters, new_chapters, strict=True):
        assert text_of(client, fresh["id"]) == text_of(client, old["id"])
        warned = client.get(f"/api/v1/chapters/{fresh['id']}/warnings", headers=AUTH).json()
        kept = client.get(f"/api/v1/chapters/{old['id']}/warnings", headers=AUTH).json()
        assert [w["reason"] for w in warned["warnings"]] == [w["reason"] for w in kept["warnings"]]
    # The card names are found again (the name index).
    found = client.get(f"/api/v1/works/{new}/cards", headers=AUTH, params={"q": "테오"}).json()
    assert [card["name"] for card in found["cards"]] == ["테오"]
    # The cover: the same image under a new name.
    assert work["cover_id"] is not None and work["cover_id"] != "w_01"
    image = client.get(f"/api/v1/works/{new}/covers/{work['cover_id']}/image", headers=AUTH)
    assert image.content == IMAGE
    assert len(list((tmp_path / "images" / "covers").iterdir())) == 2
    # The original is untouched, and a second import is another work again.
    assert client.get("/api/v1/works/w_01", headers=AUTH).json()["title"] == "책"
    again = take(client, file).json()
    assert again["id"] not in (new, "w_01")
    assert again["title"] == "책 (가져옴)"
    assert not list((tmp_path / "data").glob("tmp/*"))
    assert not list((tmp_path / "tmp").glob("*"))


def test_a_backup_holds_one_work_and_says_what_made_it(
    client: TestClient, conn: sqlite3.Connection, full: list[dict[str, Any]], tmp_path: Path
) -> None:
    conn.execute(
        "INSERT INTO work (id, title, updated_at) "
        "VALUES ('w_02', '다른 책', '2026-11-04T00:00:00Z')"
    )
    file = tmp_path / "책.aiplot"
    assert make(client, file).status_code == 200
    with zipfile.ZipFile(file) as package:
        names = package.namelist()
        manifest = json.loads(package.read("manifest.json"))
        cover = [n for n in names if n.startswith("images/covers/")]
        assert len(cover) == 1 and package.read(cover[0]) == IMAGE
        package.extract("data/work.db", tmp_path / "out")
    assert sorted(n for n in names if not n.startswith("images/")) == [
        "data/work.db",
        "manifest.json",
    ]
    assert manifest["format"] == "aiplot-backup"
    assert manifest["format_version"] == 1
    assert manifest["data_version"] == len(discover())
    assert (manifest["work_id"], manifest["title"]) == ("w_01", "책")
    assert manifest["app_version"]
    copy = connect(tmp_path / "out" / "data" / "work.db")
    try:
        assert [row[0] for row in copy.execute("SELECT id FROM work")] == ["w_01"]
        for table in ("snapshot", "technique_card", "technique_tag"):
            assert copy.execute(f"SELECT count(*) FROM {table}").fetchone()[0] == 0
    finally:
        copy.close()
    assert not list((tmp_path / "tmp").glob("*"))


def test_an_older_backup_is_migrated(client: TestClient, tmp_path: Path) -> None:
    old = tmp_path / "old.db"
    copy = connect(old)
    try:
        migrate(copy, discover()[:11])
        copy.execute(
            "INSERT INTO work (id, title, updated_at) "
            "VALUES ('w_old', '옛 책', '2026-01-01T00:00:00Z')"
        )
        copy.execute("PRAGMA journal_mode = DELETE")
    finally:
        copy.close()
    file = tmp_path / "옛 책.aiplot"
    manifest = {
        "format": "aiplot-backup",
        "format_version": 1,
        "app_version": "0.0.1",
        "data_version": 11,
        "work_id": "w_old",
        "title": "옛 책",
        "created_at": "2026-01-01T00:00:00Z",
    }
    with zipfile.ZipFile(file, "w") as package:
        package.writestr("manifest.json", json.dumps(manifest))
        package.write(old, "data/work.db")
    response = take(client, file)
    assert response.status_code == 201, response.json()
    assert response.json()["title"] == "옛 책 (가져옴)"
    assert response.json()["stage"] == 1


def zipped(path: Path, manifest: dict[str, Any] | None, database: bytes | None = None) -> Path:
    with zipfile.ZipFile(path, "w") as package:
        if manifest is not None:
            package.writestr("manifest.json", json.dumps(manifest))
        if database is not None:
            package.writestr("data/work.db", database)
    return path


def test_a_newer_or_foreign_file_is_refused(
    client: TestClient, conn: sqlite3.Connection, tmp_path: Path
) -> None:
    good = {
        "format": "aiplot-backup",
        "format_version": 1,
        "app_version": "9.0.0",
        "data_version": len(discover()),
        "work_id": "w_x",
        "title": "책",
        "created_at": "2030-01-01T00:00:00Z",
    }
    before = counts(conn)
    too_new = zipped(tmp_path / "a.aiplot", {**good, "data_version": len(discover()) + 1})
    assert error(take(client, too_new)) == (409, "BACKUP_TOO_NEW")
    newer_format = zipped(tmp_path / "b.aiplot", {**good, "format_version": 2})
    assert error(take(client, newer_format)) == (409, "BACKUP_TOO_NEW")
    (tmp_path / "c.aiplot").write_text("아님", encoding="utf-8")
    for bad in (
        tmp_path / "c.aiplot",
        zipped(tmp_path / "d.aiplot", None),
        zipped(tmp_path / "e.aiplot", {**good, "format": "other"}),
        zipped(tmp_path / "f.aiplot", good),
        zipped(tmp_path / "g.aiplot", good, b"not a database"),
        # A database by its header only: opening it fails after the file is open.
        zipped(tmp_path / "h.aiplot", good, backup.SQLITE_HEADER + bytes([255]) * 200),
    ):
        assert error(take(client, bad)) == (422, "BACKUP_INVALID"), bad
    assert error(take(client, "relative.aiplot")) == (422, "BACKUP_PATH_INVALID")
    assert error(take(client, tmp_path / "none.aiplot")) == (422, "BACKUP_PATH_INVALID")
    assert counts(conn) == before
    assert not list((tmp_path / "tmp").glob("*"))


def test_where_a_backup_goes(
    client: TestClient,
    conn: sqlite3.Connection,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    assert error(make(client, tmp_path / "x.aiplot", "w_none")) == (404, "WORK_NOT_FOUND")
    for path in (Path("x.aiplot"), tmp_path / "none" / "x.aiplot", tmp_path):
        assert error(make(client, path)) == (422, "BACKUP_PATH_INVALID"), path
    target = tmp_path / "x.aiplot"
    target.write_text("예전 백업", encoding="utf-8")

    def refuse(src: Any, dst: Any) -> None:
        raise PermissionError(13, "Permission denied")

    monkeypatch.setattr(os, "replace", refuse)
    response = make(client, target)
    assert error(response) == (500, "BACKUP_WRITE_FAILED")
    assert target.read_text(encoding="utf-8") == "예전 백업"
    assert sorted(p.name for p in tmp_path.iterdir() if p.is_file()) == ["x.aiplot"]
    assert not list((tmp_path / "tmp").glob("*"))


def test_an_imported_title_keeps_its_mark_within_the_limit() -> None:
    assert backup.imported_title("  기사의   노래 ") == "기사의 노래 (가져옴)"
    long = "가" * 100
    title = backup.imported_title(long)
    assert len(title) == 100 and title.endswith(" (가져옴)")


def test_only_whole_ids_are_renamed() -> None:
    mapping = {"c_ab12": "c_ff00", "cv_77": "cv_88"}
    assert backup.rewrite('{"target_id": "c_ab12"}', mapping) == '{"target_id": "c_ff00"}'
    assert backup.rewrite("covers/cv_77.webp", mapping) == "covers/cv_88.webp"
    # Part of a longer word, or an id not in the backup: left as it is.
    assert backup.rewrite("xc_ab12 c_ab123 c_zz", mapping) == "xc_ab12 c_ab123 c_zz"


def tampered(source: Path, target: Path, tmp_path: Path, sql: str) -> Path:
    """The backup at source with sql run on its database, zipped again at target."""
    work = tmp_path / "tampered"
    with zipfile.ZipFile(source) as package:
        package.extractall(work)
    copy = connect(work / "data" / "work.db")
    try:
        copy.execute("PRAGMA foreign_keys = OFF")
        copy.execute(sql)
        copy.execute("PRAGMA journal_mode = DELETE")
    finally:
        copy.close()
    with zipfile.ZipFile(target, "w") as package:
        for file in work.rglob("*"):
            if file.is_file():
                package.write(file, file.relative_to(work).as_posix())
    return target


def test_a_backup_reaching_outside_itself_is_refused(
    client: TestClient, conn: sqlite3.Connection, full: list[dict[str, Any]], tmp_path: Path
) -> None:
    file = tmp_path / "책.aiplot"
    assert make(client, file).status_code == 200
    conn.execute(
        "INSERT INTO work (id, title, updated_at) "
        "VALUES ('w_other', '남의 책', '2026-11-04T00:00:00Z')"
    )
    before = counts(conn)
    for at, sql in enumerate(
        (
            # A card slipped into another work of this library.
            "UPDATE card SET work_id = 'w_other' WHERE id = 'c_teo'",
            # A relation to a card the backup does not hold.
            "UPDATE char_relation SET to_id = 'c_elsewhere' WHERE rowid = 1",
            # A cover path out of the images dir (a backslash is a separator on Windows).
            r"UPDATE work_cover SET path = 'covers\..\..\data\aiplot.db'",
            r"UPDATE work_cover SET path = 'covers/../../x.webp'",
        )
    ):
        bad = tampered(file, tmp_path / f"bad{at}.aiplot", tmp_path, sql)
        assert error(take(client, bad)) == (422, "BACKUP_INVALID"), sql
    assert counts(conn) == before
    assert len(list((tmp_path / "images" / "covers").iterdir())) == 1


def test_a_cover_whose_file_is_gone_leaves_the_backup_still_importable(
    client: TestClient, conn: sqlite3.Connection, full: list[dict[str, Any]], tmp_path: Path
) -> None:
    for image in (tmp_path / "images" / "covers").iterdir():
        image.unlink()
    file = tmp_path / "책.aiplot"
    assert make(client, file).status_code == 200
    response = take(client, file)
    assert response.status_code == 201, response.json()
    assert response.json()["cover_id"] is None


def test_versions_written_during_an_import_keep_their_ids(
    client: TestClient,
    conn: sqlite3.Connection,
    full: list[dict[str, Any]],
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    file = tmp_path / "책.aiplot"
    assert make(client, file).status_code == 200
    beat = full[1]["beats"][0]["id"]
    real = backup.finish

    def and_a_job_writes(*args: Any) -> None:
        real(*args)
        # A chapter job of another work stores a version meanwhile.
        write(conn, beat, 1, "그사이 쓴 비트.")

    monkeypatch.setattr(backup, "finish", and_a_job_writes)
    response = take(client, file)
    assert response.status_code == 201, response.json()
    new = response.json()["id"]
    # The imported warning still sits on the imported version it was raised on.
    row = conn.execute(
        "SELECT v.text FROM warning AS w JOIN beat_version AS v ON v.id = w.version_id "
        "JOIN beat ON beat.id = v.beat_id JOIN chapter ON chapter.id = beat.chapter_id "
        "WHERE chapter.work_id = ?",
        (new,),
    ).fetchone()
    assert row["text"] == "테오는 부두에 섰다."
