# GENERATED from schemas/ by `npm run codegen` in schemas/. Do not edit.

from __future__ import annotations

from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, StrictInt, StrictStr

from ..common import work_id as work_id_1


class BackupManifest(BaseModel):
    model_config = ConfigDict(
        extra="forbid",
    )
    format: Literal["aiplot-backup"]
    format_version: Annotated[
        StrictInt,
        Field(
            description="The zip's layout: manifest.json, data/work.db, images/{path} per cover.",
            ge=1,
        ),
    ]
    app_version: StrictStr
    data_version: Annotated[
        StrictInt,
        Field(
            description="PRAGMA user_version of data/work.db: the migrations it has.",
            ge=1,
        ),
    ]
    work_id: work_id_1.WorkId
    title: StrictStr
    created_at: Annotated[StrictStr, Field(description="ISO 8601 UTC.")]
