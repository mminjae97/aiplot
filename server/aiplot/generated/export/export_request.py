# GENERATED from schemas/ by `npm run codegen` in schemas/. Do not edit.

from __future__ import annotations

from typing import Annotated

from pydantic import BaseModel, ConfigDict, Field, StrictStr

from ..common import chapter_id
from . import export_format, export_layout


class ExportRequest(BaseModel):
    model_config = ConfigDict(
        extra="forbid",
    )
    chapters: Annotated[
        list[chapter_id.ChapterId],
        Field(
            description="Exported in the work's order, whatever the order here.",
            min_length=1,
        ),
    ]
    format: export_format.ExportFormat
    layout: export_layout.ExportLayout | None = None
    path: Annotated[
        StrictStr | None,
        Field(
            description="Files only, absolute: merged = the file (an existing one is replaced), each = the folder (existing files are kept, new names get (2), (3)…).",
            min_length=1,
        ),
    ] = None
