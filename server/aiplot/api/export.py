"""원고 내보내기 (§11, §16 misc): chapters as text to copy or as files."""

from fastapi import APIRouter

from aiplot.api.deps import Db
from aiplot.api.errors import AppError
from aiplot.generated.export.export_request import ExportRequest
from aiplot.generated.export.export_result import ExportResult
from aiplot.services import export, works

router = APIRouter()


@router.post("/works/{workId}/export")
def export_chapters(db: Db, workId: str, body: ExportRequest) -> ExportResult:
    """Any stage (§11); only chapters written to their end."""
    try:
        return export.export(db, workId, body.chapters, body.format, body.layout, body.path)
    except works.WorkNotFoundError as exc:
        raise AppError(404, "WORK_NOT_FOUND", f"no work {workId}") from exc
    except export.ChaptersInvalidError as exc:
        raise AppError(
            422, "EXPORT_CHAPTERS_INVALID", str(exc), "pick chapters written to their end"
        ) from exc
    except export.PathInvalidError as exc:
        raise AppError(422, "EXPORT_PATH_INVALID", str(exc)) from exc
    except export.WriteFailedError as exc:
        raise AppError(
            500, "EXPORT_WRITE_FAILED", str(exc), "close the file if it is open, or pick another"
        ) from exc
