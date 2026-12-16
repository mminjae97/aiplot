# GENERATED from schemas/ by `npm run codegen` in schemas/. Do not edit.

from __future__ import annotations

from typing import Annotated

from pydantic import BaseModel, ConfigDict, Field, StrictInt, StrictStr


class BackupResult(BaseModel):
    model_config = ConfigDict(
        extra="forbid",
    )
    path: StrictStr
    bytes: Annotated[StrictInt, Field(ge=0)]
