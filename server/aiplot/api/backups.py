"""백업 생성 and 백업 파일에서 가져오기 (§11, §16 misc)."""

from pathlib import Path

from fastapi import APIRouter, Request

from aiplot.api.deps import Db
from aiplot.api.errors import AppError
from aiplot.generated.backup.backup_import import BackupImport
from aiplot.generated.backup.backup_request import BackupRequest
from aiplot.generated.backup.backup_result import BackupResult
from aiplot.generated.works.work import Work
from aiplot.services import backup, works

router = APIRouter()


def dirs(request: Request) -> tuple[Path, Path]:
    """The images dir, and a scratch dir inside the data dir (§6: no app data outside it)."""
    images: Path = request.app.state.images_dir
    db_path: Path = request.app.state.db_path
    return images, db_path.parent.parent / "tmp"


@router.post("/works/{workId}/backup")
def create_backup(db: Db, request: Request, workId: str, body: BackupRequest) -> BackupResult:
    """Any stage; user-initiated only (§6: no automatic backups)."""
    images, tmp = dirs(request)
    try:
        return backup.create(db, images, tmp, workId, body.path)
    except works.WorkNotFoundError as exc:
        raise AppError(404, "WORK_NOT_FOUND", f"no work {workId}") from exc
    except backup.PathInvalidError as exc:
        raise AppError(422, "BACKUP_PATH_INVALID", str(exc)) from exc
    except backup.WriteFailedError as exc:
        raise AppError(
            500, "BACKUP_WRITE_FAILED", str(exc), "close the file if it is open, or pick another"
        ) from exc


@router.post("/backups/import", status_code=201)
def import_backup(db: Db, request: Request, body: BackupImport) -> Work:
    """A new work "{title} (가져옴)"; an older backup is migrated, a newer one refused."""
    images, tmp = dirs(request)
    try:
        return backup.import_backup(db, images, tmp, body.path)
    except backup.PathInvalidError as exc:
        raise AppError(422, "BACKUP_PATH_INVALID", str(exc)) from exc
    except backup.BackupInvalidError as exc:
        raise AppError(422, "BACKUP_INVALID", str(exc), "pick a .aiplot file Aiplot made") from exc
    except backup.BackupTooNewError as exc:
        raise AppError(
            409, "BACKUP_TOO_NEW", str(exc), "update Aiplot to open this backup"
        ) from exc
    except OSError as exc:
        raise AppError(500, "BACKUP_IMPORT_FAILED", str(exc)) from exc
