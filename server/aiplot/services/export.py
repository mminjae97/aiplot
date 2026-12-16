"""원고 내보내기 (§11 Export): chapters written to their end as text for the platforms' editors,
or as txt / docx files at a path the user chose. One layout for all: every paragraph its own
line, a blank line between paragraphs; a merged file puts each chapter under its title."""

import contextlib
import os
import re
import secrets
import sqlite3
import zipfile
from dataclasses import dataclass
from io import BytesIO
from pathlib import Path
from xml.sax.saxutils import escape

from aiplot.db import chapters as chapters_db
from aiplot.generated.export.export_format import ExportFormat
from aiplot.generated.export.export_layout import ExportLayout
from aiplot.generated.export.export_result import ExportedChapter, ExportResult
from aiplot.services import works
from aiplot.services.write_context import count_chars


class ChaptersInvalidError(ValueError):
    """A chapter not of the work, or not written to its end."""


class PathInvalidError(ValueError):
    """No usable path for files, or a path sent with copy."""


class WriteFailedError(OSError):
    """The OS refused the file (in use, no permission, disk full…)."""


@dataclass(frozen=True)
class Exported:
    id: str
    number: int
    paragraphs: list[str]

    @property
    def title(self) -> str:
        return f"{self.number}화"

    @property
    def text(self) -> str:
        return "\n\n".join(self.paragraphs)


def paragraphs(beat_texts: list[str]) -> list[str]:
    """The beats' lines in order, each trimmed, blank ones dropped (breaks normalised: the
    stored texts keep a line per paragraph and may hold blank lines)."""
    return [
        line.strip()
        for text in beat_texts
        for line in text.replace("\r\n", "\n").replace("\r", "\n").split("\n")
        if line.strip()
    ]


def collect(conn: sqlite3.Connection, work_id: str, chapter_ids: list[str]) -> list[Exported]:
    """The asked chapters in the work's order; every one must be written to its end."""
    if len(set(chapter_ids)) != len(chapter_ids):
        raise ChaptersInvalidError("a chapter is asked twice")
    found: list[Exported] = []
    for chapter_id in chapter_ids:
        chapter = chapters_db.chapter_text(conn, chapter_id)
        row = chapters_db.get_chapter(conn, chapter_id)
        if chapter is None or row is None or row.work_id != work_id:
            raise ChaptersInvalidError(f"no chapter {chapter_id} in the work")
        texts = [beat.text for beat in chapter.beats]
        if not texts or any(text is None for text in texts):
            raise ChaptersInvalidError(f"chapter {chapter.number} is not written to its end")
        found.append(
            Exported(chapter.id, chapter.number, paragraphs([t for t in texts if t is not None]))
        )
    return sorted(found, key=lambda chapter: chapter.number)


# Windows file names: no reserved characters, no trailing dot or space, no device names.
RESERVED_CHARS = re.compile(r'[<>:"/\\|?*\x00-\x1f]')
DEVICE_NAMES = re.compile(r"^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$", re.IGNORECASE)


def safe_name(name: str) -> str:
    cleaned = RESERVED_CHARS.sub(" ", name)
    cleaned = re.sub(r"\s+", " ", cleaned).strip().rstrip(". ")
    if not cleaned or DEVICE_NAMES.match(cleaned):
        cleaned = f"_{cleaned}"
    return cleaned[:150]


def free_path(folder: Path, stem: str, suffix: str) -> Path:
    """stem.suffix in the folder, or stem (2).suffix, (3)… when taken: never over a file."""
    path = folder / f"{stem}{suffix}"
    k = 2
    while path.exists():
        path = folder / f"{stem} ({k}){suffix}"
        k += 1
    return path


def txt_bytes(chapters: list[Exported], titled: bool) -> bytes:
    """UTF-8 with a BOM and CRLF breaks, as Windows editors read best."""
    parts = [f"{c.title}\n\n{c.text}" if titled else c.text for c in chapters]
    text = "\n\n\n".join(parts) + "\n"
    return "﻿".encode() + text.replace("\n", "\r\n").encode()


# XML 1.0 refuses these characters even escaped.
XML_INVALID = re.compile("[^\t\n\r\x20-퟿-�\U00010000-\U0010ffff]")
FONT = "맑은 고딕"

CONTENT_TYPES = (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
    '<Default Extension="rels" '
    'ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
    '<Default Extension="xml" ContentType="application/xml"/>'
    '<Override PartName="/word/document.xml" ContentType="application/'
    'vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>'
    '<Override PartName="/word/styles.xml" ContentType="application/'
    'vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>'
    "</Types>"
)
PACKAGE_RELS = (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/'
    'relationships/officeDocument" Target="word/document.xml"/>'
    "</Relationships>"
)
DOCUMENT_RELS = (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/'
    'relationships/styles" Target="styles.xml"/>'
    "</Relationships>"
)
W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
STYLES = (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    f'<w:styles xmlns:w="{W}">'
    "<w:docDefaults><w:rPrDefault><w:rPr>"
    f'<w:rFonts w:ascii="{FONT}" w:hAnsi="{FONT}" w:eastAsia="{FONT}" w:cs="{FONT}"/>'
    '<w:sz w:val="22"/><w:szCs w:val="22"/><w:lang w:val="ko-KR" w:eastAsia="ko-KR"/>'
    "</w:rPr></w:rPrDefault>"
    '<w:pPrDefault><w:pPr><w:spacing w:after="0" w:line="360" w:lineRule="auto"/>'
    "</w:pPr></w:pPrDefault></w:docDefaults>"
    '<w:style w:type="paragraph" w:default="1" w:styleId="Normal">'
    '<w:name w:val="Normal"/><w:qFormat/></w:style>'
    '<w:style w:type="paragraph" w:styleId="Heading1">'
    '<w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/>'
    '<w:qFormat/><w:pPr><w:keepNext/><w:spacing w:after="240"/><w:outlineLvl w:val="0"/>'
    '</w:pPr><w:rPr><w:b/><w:bCs/><w:sz w:val="32"/><w:szCs w:val="32"/></w:rPr></w:style>'
    "</w:styles>"
)


def run(text: str) -> str:
    return f'<w:r><w:t xml:space="preserve">{escape(XML_INVALID.sub("", text))}</w:t></w:r>'


def docx_document(chapters: list[Exported], titled: bool) -> str:
    """A paragraph per paragraph and an empty one between them; a merged file opens each
    chapter on a new page under its title (a Heading 1, so Word's navigation lists it)."""
    body: list[str] = []
    for at, chapter in enumerate(chapters):
        if titled:
            page = "<w:pageBreakBefore/>" if at > 0 else ""
            body.append(
                f'<w:p><w:pPr><w:pStyle w:val="Heading1"/>{page}</w:pPr>{run(chapter.title)}</w:p>'
            )
        for k, paragraph in enumerate(chapter.paragraphs):
            if k > 0:
                body.append("<w:p/>")
            body.append(f"<w:p>{run(paragraph)}</w:p>")
    # A4, margins of an inch.
    section = (
        '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" '
        'w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr>'
    )
    return (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        f'<w:document xmlns:w="{W}"><w:body>{"".join(body)}{section}</w:body></w:document>'
    )


def docx_bytes(chapters: list[Exported], titled: bool) -> bytes:
    buffer = BytesIO()
    with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED) as package:
        package.writestr("[Content_Types].xml", CONTENT_TYPES)
        package.writestr("_rels/.rels", PACKAGE_RELS)
        package.writestr("word/_rels/document.xml.rels", DOCUMENT_RELS)
        package.writestr("word/styles.xml", STYLES)
        package.writestr("word/document.xml", docx_document(chapters, titled))
    return buffer.getvalue()


def file_bytes(kind: ExportFormat, chapters: list[Exported], titled: bool) -> bytes:
    if kind == "docx":
        return docx_bytes(chapters, titled)
    return txt_bytes(chapters, titled)


def write_files(files: list[tuple[Path, bytes]]) -> None:
    """All or none: every file first as a temporary one beside it, then each moved in place.
    On a failure the temporary files go and so do the files already moved in, which are new
    (a folder's files never replace one; a merged export is a single file)."""
    # A name of its own: never a file the user already has.
    token = secrets.token_hex(4)
    parts = [(path.with_name(f"{path.name}.{token}.part"), path) for path, _ in files]
    moved: list[Path] = []
    current = files[0][0] if files else None
    try:
        for (part, path), (_, data) in zip(parts, files, strict=True):
            current = path
            part.write_bytes(data)
        for part, path in parts:
            current = path
            os.replace(part, path)
            moved.append(path)
    except OSError as exc:
        for leftover in [part for part, _ in parts] + moved:
            with contextlib.suppress(OSError):
                leftover.unlink(missing_ok=True)
        raise WriteFailedError(f"{current}: {exc.strerror or exc}") from exc


def export(
    conn: sqlite3.Connection,
    work_id: str,
    chapter_ids: list[str],
    kind: ExportFormat,
    layout: ExportLayout | None,
    path: str | None,
) -> ExportResult:
    work = works.get(conn, work_id)
    if work is None:
        raise works.WorkNotFoundError(work_id)
    found = collect(conn, work_id, chapter_ids)
    listed = [
        ExportedChapter(
            id=c.id,
            number=c.number,
            chars=count_chars(c.text),
            text=c.text if kind == "copy" else None,
        )
        for c in found
    ]
    total = sum(c.chars for c in listed)
    if kind == "copy":
        if layout is not None or path is not None:
            raise PathInvalidError("copy takes no layout or path")
        return ExportResult(chars=total, chapters=listed, files=[])
    if layout is None or path is None:
        raise PathInvalidError("files need a layout and a path")
    target = Path(path)
    if not target.is_absolute():
        raise PathInvalidError(f"{path} is not absolute")
    suffix = f".{kind}"
    files: list[tuple[Path, bytes]] = []
    if layout == "merged":
        if not target.parent.is_dir() or target.is_dir():
            raise PathInvalidError(f"{path} is not a file in an existing folder")
        files.append((target, file_bytes(kind, found, titled=True)))
    else:
        if not target.is_dir():
            raise PathInvalidError(f"{path} is not a folder")
        stem = safe_name(work.title)
        for chapter in found:
            # Chapter titles differ, so the batch's own names never meet.
            file = free_path(target, f"{stem} {chapter.title}", suffix)
            files.append((file, file_bytes(kind, [chapter], titled=False)))
    write_files(files)
    return ExportResult(chars=total, chapters=listed, files=[str(p) for p, _ in files])
