# GENERATED from schemas/ by `npm run codegen` in schemas/. Do not edit.

from __future__ import annotations

from typing import Annotated

from pydantic import BaseModel, ConfigDict, Field, StrictInt, StrictStr

from ..common import chapter_id


class ExportedChapter(BaseModel):
    model_config = ConfigDict(
        extra="forbid",
    )
    id: chapter_id.ChapterId
    number: Annotated[StrictInt, Field(ge=1)]
    chars: Annotated[StrictInt, Field(ge=0)]
    text: Annotated[
        StrictStr | None,
        Field(
            description="copy only: the chapter's text, a blank line between paragraphs; null for files."
        ),
    ]


class ExportResult(BaseModel):
    model_config = ConfigDict(
        extra="forbid",
    )
    chars: Annotated[StrictInt, Field(ge=0)]
    chapters: list[ExportedChapter]
    files: list[StrictStr]
