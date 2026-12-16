# GENERATED from schemas/ by `npm run codegen` in schemas/. Do not edit.

from __future__ import annotations

from typing import Annotated

from pydantic import BaseModel, ConfigDict, Field, StrictStr


class BackupRequest(BaseModel):
    model_config = ConfigDict(
        extra="forbid",
    )
    path: Annotated[StrictStr, Field(min_length=1)]
