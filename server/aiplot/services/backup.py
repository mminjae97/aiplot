"""백업 생성 and 백업 파일에서 가져오기 (§11): a work in one `.aiplot` zip (its database rows,
its cover images, the app and data versions; no models, no snapshots), taken back in as a new
work "{title} (가져옴)" under fresh ids, never over one; an older backup is migrated first."""

import contextlib
import json
import os
import re
import secrets
import shutil
import sqlite3
import zipfile
from datetime import UTC, datetime
from importlib import metadata
from pathlib import Path, PurePosixPath

from pydantic import ValidationError

from aiplot.db import backups as db
from aiplot.db.connection import connect, transaction
from aiplot.db.migrate import MigrationError, discover, migrate
from aiplot.db.snapshots import copy_database
from aiplot.generated.backup.backup_manifest import BackupManifest
from aiplot.generated.backup.backup_result import BackupResult
from aiplot.generated.works.work import Work
from aiplot.services import cards, works

FORMAT = "aiplot-backup"
FORMAT_VERSION = 1
MANIFEST = "manifest.json"
DATABASE = "data/work.db"
IMAGES = "images"
IMPORTED = " (가져옴)"
SQLITE_HEADER = b"SQLite format 3\x00"


class PathInvalidError(ValueError):
    """Not an absolute path to a file in an existing folder."""


class BackupInvalidError(ValueError):
    """Not an Aiplot backup, or a damaged one."""


class BackupTooNewError(ValueError):
    """Made by a newer Aiplot: its data is past this app's migrations."""


class WriteFailedError(OSError):
    """The OS refused a file (in use, no permission, disk full…)."""


def app_version() -> str:
    try:
        return metadata.version("aiplot")
    except metadata.PackageNotFoundError:
        return "unknown"


def now() -> str:
    return datetime.now(UTC).isoformat().replace("+00:00", "Z")


def scratch(tmp_dir: Path, suffix: str) -> Path:
    tmp_dir.mkdir(parents=True, exist_ok=True)
    return tmp_dir / f"backup-{secrets.token_hex(8)}{suffix}"


def remove_database(path: Path) -> None:
    for leftover in (path, Path(f"{path}-wal"), Path(f"{path}-shm"), Path(f"{path}-journal")):
        with contextlib.suppress(OSError):
            leftover.unlink(missing_ok=True)


def image_entry(relative: str) -> str:
    return f"{IMAGES}/{relative}"


# How covers.add names a cover file; nothing else is taken (no other folder, no backslash).
COVER_PATH = re.compile(r"covers/[0-9A-Za-z_]+\.webp")


def safe_relative(relative: str) -> PurePosixPath:
    """A cover's path under the images dir, as the app makes them, never out of it."""
    if not COVER_PATH.fullmatch(relative):
        raise BackupInvalidError(f"bad image path {relative!r}")
    return PurePosixPath(relative)


def inside(images_dir: Path, relative: str) -> Path:
    target = images_dir / safe_relative(relative)
    if not target.resolve().is_relative_to(images_dir.resolve()):
        raise BackupInvalidError(f"bad image path {relative!r}")
    return target


def create(
    conn: sqlite3.Connection, images_dir: Path, tmp_dir: Path, work_id: str, path: str
) -> BackupResult:
    work = works.get(conn, work_id)
    if work is None:
        raise works.WorkNotFoundError(work_id)
    target = Path(path)
    if not target.is_absolute() or not target.parent.is_dir() or target.is_dir():
        raise PathInvalidError(f"{path} is not a file in an existing folder")
    database = scratch(tmp_dir, ".db")
    part = target.with_name(f"{target.name}.{secrets.token_hex(4)}.part")
    try:
        copy_database(conn, database)
        version, covers = db.keep_only(database, work_id)
        # A cover whose file is gone (deleted outside the app) leaves the backup with its row,
        # so the backup can always be taken in again.
        missing = [r for r in covers if not inside(images_dir, r).is_file()]
        if missing:
            db.drop_covers(database, missing)
            covers = [r for r in covers if r not in missing]
        manifest = BackupManifest(
            format=FORMAT,
            format_version=FORMAT_VERSION,
            app_version=app_version(),
            data_version=version,
            work_id=work_id,
            title=work.title,
            created_at=now(),
        )
        with zipfile.ZipFile(part, "w", zipfile.ZIP_DEFLATED) as package:
            package.writestr(MANIFEST, manifest.model_dump_json(indent=2))
            package.write(database, DATABASE)
            for relative in covers:
                # Already compressed (WebP): stored as is.
                package.write(
                    inside(images_dir, relative), image_entry(relative), zipfile.ZIP_STORED
                )
        os.replace(part, target)
    except OSError as exc:
        raise WriteFailedError(f"{target}: {exc.strerror or exc}") from exc
    finally:
        with contextlib.suppress(OSError):
            part.unlink(missing_ok=True)
        remove_database(database)
    return BackupResult(path=str(target), bytes=target.stat().st_size)


def read_manifest(package: zipfile.ZipFile) -> BackupManifest:
    try:
        manifest = BackupManifest.model_validate_json(package.read(MANIFEST))
    except (KeyError, ValidationError, UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise BackupInvalidError(f"no valid {MANIFEST}") from exc
    if manifest.format_version > FORMAT_VERSION:
        raise BackupTooNewError(f"backup format {manifest.format_version}")
    if manifest.data_version > len(discover()):
        raise BackupTooNewError(f"data version {manifest.data_version}")
    return manifest


def imported_title(title: str) -> str:
    """ "{title} (가져옴)" within the title limit: the title is cut, never the mark."""
    room = works.TITLE_MAX - len(IMPORTED)
    return f"{works.clean_title(title)[:room].rstrip()}{IMPORTED}"


def fresh_ids(old: set[str]) -> dict[str, str]:
    """Each id under a new one with its prefix (§5), so nothing meets a row already here."""
    return {value: f"{value.split('_', 1)[0]}_{secrets.token_hex(8)}" for value in old}


def import_backup(conn: sqlite3.Connection, images_dir: Path, tmp_dir: Path, path: str) -> Work:
    source = Path(path)
    if not source.is_absolute() or not source.is_file():
        raise PathInvalidError(f"{path} is not a file")
    database = scratch(tmp_dir, ".db")
    copied: list[Path] = []
    attached = False
    try:
        try:
            package = zipfile.ZipFile(source)
        except (zipfile.BadZipFile, OSError) as exc:
            raise BackupInvalidError(f"{source.name} is not a backup") from exc
        with package:
            manifest = read_manifest(package)
            try:
                with package.open(DATABASE) as stored, database.open("wb") as out:
                    shutil.copyfileobj(stored, out)
            except KeyError as exc:
                raise BackupInvalidError(f"no {DATABASE}") from exc
            # Opened only once it is a database: a failed open would hold the file on Windows.
            with database.open("rb") as head:
                if head.read(len(SQLITE_HEADER)) != SQLITE_HEADER:
                    raise BackupInvalidError(f"{DATABASE} is not a database")
            work_id, title, covers = prepare(database)
            if work_id != manifest.work_id:
                raise BackupInvalidError("the manifest names another work")
            mapping = fresh_ids(read_ids(database))
            new_work = mapping[work_id]
            # Cover files under their new names (the path holds the cover id).
            for relative in covers:
                entry = image_entry(relative)
                target = inside(images_dir, rewrite(relative, mapping))
                if target.exists():
                    raise BackupInvalidError(f"{target} is taken")
                target.parent.mkdir(parents=True, exist_ok=True)
                try:
                    with package.open(entry) as stored, target.open("xb") as out:
                        copied.append(target)
                        shutil.copyfileobj(stored, out)
                except KeyError as exc:
                    raise BackupInvalidError(f"no {entry}") from exc
        finish(database, mapping, new_work, imported_title(title))
        db.attach(conn, database)
        attached = True
        try:
            with transaction(conn):
                # Integer ids past this database's, read under the write lock: a job writing
                # beats meanwhile cannot take them.
                db.copy_in(conn)
                # Recomputed here as after a migration (§14): the rules may have changed since.
                cards.recompute(conn, db.card_ids(conn, new_work))
        except sqlite3.IntegrityError as exc:
            # Rows that migrate yet break a constraint: a damaged backup.
            raise BackupInvalidError(f"the backup's rows do not fit: {exc}") from exc
        work = works.get(conn, new_work)
        assert work is not None
        return work
    except BaseException:
        for file in copied:
            with contextlib.suppress(OSError):
                file.unlink(missing_ok=True)
        raise
    finally:
        if attached:
            db.detach(conn)
        remove_database(database)


def prepare(database: Path) -> tuple[str, str, list[str]]:
    """The backup's database brought to this app's version; its one work and cover paths."""
    try:
        with contextlib.closing(connect(database)) as copy:
            migrate(copy, discover())
            found = db.the_work(copy)
            if found is None:
                raise BackupInvalidError("the backup does not hold exactly one work")
            # Every reference resolves inside the backup: no row may point at a work, card or
            # plan of this library (it would join that work, or reach its files).
            if db.foreign_key_violations(copy):
                raise BackupInvalidError("the backup's rows point outside it")
            covers = db.all_cover_paths(copy)
            for relative in covers:
                safe_relative(relative)
            return found[0], found[1], covers
    except (sqlite3.DatabaseError, MigrationError) as exc:
        raise BackupInvalidError(f"the backup's data cannot be read: {exc}") from exc


def read_ids(database: Path) -> set[str]:
    with contextlib.closing(connect(database)) as copy:
        return db.text_ids(copy)


def rewrite(value: str, mapping: dict[str, str]) -> str:
    if "_" not in value:
        return value
    return db.ID_TOKEN.sub(lambda m: mapping.get(m.group(0), m.group(0)), value)


def finish(database: Path, mapping: dict[str, str], work_id: str, title: str) -> None:
    """Fresh text ids and the imported title (integer ids move as the rows are copied in)."""
    with contextlib.closing(connect(database)) as copy:
        db.rewrite_text(copy, lambda value: rewrite(value, mapping))
        db.set_work(copy, work_id, title, now())
        db.settle(copy)
