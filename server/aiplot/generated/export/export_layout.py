# GENERATED from schemas/ by `npm run codegen` in schemas/. Do not edit.

from __future__ import annotations

from typing import Annotated, Literal

from pydantic import Field

type ExportLayout = Annotated[
    Literal["merged", "each"],
    Field(
        description="merged = one file, each chapter under its title; each = one file per chapter in a folder.",
        title="ExportLayout",
    ),
]
