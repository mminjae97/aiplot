# GENERATED from schemas/ by `npm run codegen` in schemas/. Do not edit.

from __future__ import annotations

from typing import Annotated, Literal

from pydantic import Field

type ExportFormat = Annotated[
    Literal["copy", "txt", "docx"],
    Field(
        description="copy = the text for the platforms' editors (the app puts it on the clipboard a chapter at a time); txt and docx = files.",
        title="ExportFormat",
    ),
]
