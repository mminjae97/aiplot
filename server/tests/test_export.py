"""원고 내보내기 (§11 Export, §16): chapters written to their end as text to copy or as txt and
docx files; breaks normalised to a blank line between paragraphs; a merged file titles each
chapter, files per chapter never replace one already in the folder."""

# Fixtures imported from other test modules (conn, client, llm, plan, written) are redefined as
# test parameters by name; that is how pytest passes them.
# ruff: noqa: F811

import os
import sqlite3
import zipfile
from pathlib import Path
from typing import Any
from xml.etree import ElementTree

import pytest
from fastapi.testclient import TestClient

from aiplot.services import export
from tests.test_direction_roles import conn  # noqa: F401
from tests.test_manuscript import write
from tests.test_plan_scenes_api import plan  # noqa: F401
from tests.test_plans_api import AUTH, client, error, llm  # noqa: F401
from tests.test_writing import written  # noqa: F401

W = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"


def post(client: TestClient, body: dict[str, Any], work_id: str = "w_01") -> Any:
    return client.post(f"/api/v1/works/{work_id}/export", headers=AUTH, json=body)


def finish(conn: sqlite3.Connection, chapter: dict[str, Any], texts: list[str]) -> None:
    """Every beat of the chapter written: the texts in turn, the last one for the rest."""
    for at, beat in enumerate(chapter["beats"]):
        write(conn, beat["id"], 1, texts[min(at, len(texts) - 1)])


@pytest.fixture
def two(conn: sqlite3.Connection, written: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """The first two chapters written to their end."""
    assert len(written) >= 3
    finish(conn, written[0], ['  그는 문을 열었다.  \r\n\r\n\r\n"누구야?"', "대답은 없었다."])
    finish(conn, written[1], ["안개가 짙었다."])
    return written


def test_copy_gives_each_chapter_with_a_blank_line_between_paragraphs(
    client: TestClient, two: list[dict[str, Any]]
) -> None:
    first, second = two[0], two[1]
    response = post(client, {"chapters": [second["id"], first["id"]], "format": "copy"})
    assert response.status_code == 200, response.json()
    found = response.json()
    rest = ["대답은 없었다."] * (len(first["beats"]) - 1)
    text = "\n\n".join(["그는 문을 열었다.", '"누구야?"', *rest])
    # The work's order, whatever the order asked.
    assert [c["id"] for c in found["chapters"]] == [first["id"], second["id"]]
    assert found["chapters"][0] == {
        "id": first["id"],
        "number": 1,
        "chars": len(text) - text.count("\n"),
        "text": text,
    }
    assert found["chars"] == sum(c["chars"] for c in found["chapters"])
    assert found["files"] == []


def test_only_chapters_of_the_work_written_to_their_end(
    client: TestClient, conn: sqlite3.Connection, two: list[dict[str, Any]]
) -> None:
    third = two[2]
    write(conn, third["beats"][0]["id"], 1, "반쯤 썼다.")
    for chapters in ([third["id"]], ["ch_nope"], [two[0]["id"], two[0]["id"]]):
        response = post(client, {"chapters": chapters, "format": "copy"})
        assert error(response) == (422, "EXPORT_CHAPTERS_INVALID")
    conn.execute(
        "INSERT INTO work (id, title, updated_at) "
        "VALUES ('w_02', '다른 책', '2026-11-04T00:00:00Z')"
    )
    response = post(client, {"chapters": [two[0]["id"]], "format": "copy"}, "w_02")
    assert error(response) == (422, "EXPORT_CHAPTERS_INVALID")
    response = post(client, {"chapters": [two[0]["id"]], "format": "copy"}, "w_none")
    assert error(response) == (404, "WORK_NOT_FOUND")
    assert error(post(client, {"chapters": [], "format": "copy"})) == (422, "VALIDATION_ERROR")


def test_a_merged_txt_titles_each_chapter_and_replaces_the_file_chosen(
    client: TestClient, two: list[dict[str, Any]], tmp_path: Path
) -> None:
    target = tmp_path / "out" / "책.txt"
    target.parent.mkdir()
    target.write_text("예전 파일", encoding="utf-8")
    ids = [two[0]["id"], two[1]["id"]]
    response = post(
        client, {"chapters": ids, "format": "txt", "layout": "merged", "path": str(target)}
    )
    assert response.status_code == 200, response.json()
    assert response.json()["files"] == [str(target)]
    data = target.read_bytes()
    assert data.startswith(b"\xef\xbb\xbf")
    text = data[3:].decode()
    assert "\n" not in text.replace("\r\n", "")
    lines = text.split("\r\n")
    assert lines[:5] == ["1화", "", "그는 문을 열었다.", "", '"누구야?"']
    second = lines.index("2화")
    assert lines[second - 3 : second] == ["대답은 없었다.", "", ""]
    assert lines[second:] == [
        "2화",
        "",
        *"\n\n".join(["안개가 짙었다."] * len(two[1]["beats"])).split("\n"),
        "",
    ]
    assert sorted(p.name for p in target.parent.iterdir()) == ["책.txt"]


def test_files_per_chapter_never_replace_one_in_the_folder(
    client: TestClient, two: list[dict[str, Any]], tmp_path: Path
) -> None:
    (tmp_path / "책 1화.txt").write_text("내 파일", encoding="utf-8")
    ids = [two[0]["id"], two[1]["id"]]
    response = post(
        client, {"chapters": ids, "format": "txt", "layout": "each", "path": str(tmp_path)}
    )
    assert response.status_code == 200, response.json()
    assert response.json()["files"] == [
        str(tmp_path / "책 1화 (2).txt"),
        str(tmp_path / "책 2화.txt"),
    ]
    assert (tmp_path / "책 1화.txt").read_text(encoding="utf-8") == "내 파일"
    # No title inside: one chapter, ready to upload.
    text = (tmp_path / "책 2화.txt").read_bytes()[3:].decode()
    assert text.startswith("안개가 짙었다.\r\n\r\n")


def paragraphs_of(path: Path) -> list[tuple[str | None, bool, str]]:
    """(style, page break before, text) per paragraph of the docx's document."""
    with zipfile.ZipFile(path) as package:
        names = set(package.namelist())
        assert {"[Content_Types].xml", "_rels/.rels", "word/styles.xml"} <= names
        ElementTree.fromstring(package.read("word/styles.xml"))
        root = ElementTree.fromstring(package.read("word/document.xml"))
    found = []
    for p in root.iter(f"{W}p"):
        style = p.find(f"{W}pPr/{W}pStyle")
        found.append(
            (
                None if style is None else style.get(f"{W}val"),
                p.find(f"{W}pPr/{W}pageBreakBefore") is not None,
                "".join(t.text or "" for t in p.iter(f"{W}t")),
            )
        )
    return found


def test_a_merged_docx_opens_each_chapter_on_a_new_page_under_its_title(
    client: TestClient, conn: sqlite3.Connection, two: list[dict[str, Any]], tmp_path: Path
) -> None:
    # Characters XML refuses are dropped, the others escaped.
    write(conn, two[1]["beats"][0]["id"], 2, "A & <B>\x0b끝.")
    target = tmp_path / "책.docx"
    ids = [two[0]["id"], two[1]["id"]]
    response = post(
        client, {"chapters": ids, "format": "docx", "layout": "merged", "path": str(target)}
    )
    assert response.status_code == 200, response.json()
    found = paragraphs_of(target)
    assert found[:4] == [
        ("Heading1", False, "1화"),
        (None, False, "그는 문을 열었다."),
        (None, False, ""),
        (None, False, '"누구야?"'),
    ]
    second = found.index(("Heading1", True, "2화"))
    assert found[second + 1] == (None, False, "A & <B>끝.")


def test_paths_for_files_only_and_usable(
    client: TestClient, two: list[dict[str, Any]], tmp_path: Path
) -> None:
    ids = [two[0]["id"]]
    for body in (
        {"format": "copy", "path": str(tmp_path / "a.txt"), "layout": "merged"},
        {"format": "txt", "path": str(tmp_path / "a.txt")},
        {"format": "txt", "layout": "merged"},
        {"format": "txt", "layout": "merged", "path": "a.txt"},
        {"format": "txt", "layout": "merged", "path": str(tmp_path / "none" / "a.txt")},
        {"format": "txt", "layout": "merged", "path": str(tmp_path)},
        {"format": "docx", "layout": "each", "path": str(tmp_path / "none")},
    ):
        response = post(client, {"chapters": ids, **body})
        assert error(response) == (422, "EXPORT_PATH_INVALID"), body
    assert list(tmp_path.iterdir()) == [tmp_path / "data"]


def test_a_file_the_os_refuses_leaves_nothing_half_written(
    client: TestClient, two: list[dict[str, Any]], tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    def refuse(src: Any, dst: Any) -> None:
        raise PermissionError(13, "Permission denied")

    monkeypatch.setattr(os, "replace", refuse)
    target = tmp_path / "책.txt"
    target.write_text("내 파일", encoding="utf-8")
    body = {"chapters": [two[0]["id"]], "format": "txt", "layout": "merged", "path": str(target)}
    response = post(client, body)
    assert error(response) == (500, "EXPORT_WRITE_FAILED")
    assert "Permission denied" in response.json()["message"]
    # The file chosen keeps what it held; no temporary file is left.
    assert target.read_text(encoding="utf-8") == "내 파일"
    assert sorted(p.name for p in tmp_path.iterdir()) == ["data", "책.txt"]


def test_files_per_chapter_are_all_written_or_none(
    client: TestClient, two: list[dict[str, Any]], tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    out = tmp_path / "out"
    out.mkdir()
    (out / "책 1화.txt").write_text("내 파일", encoding="utf-8")
    moves: list[Any] = []
    real = os.replace

    def second_fails(src: Any, dst: Any) -> None:
        moves.append(dst)
        if len(moves) == 2:
            raise OSError(28, "No space left on device")
        real(src, dst)

    monkeypatch.setattr(os, "replace", second_fails)
    ids = [two[0]["id"], two[1]["id"]]
    body = {"chapters": ids, "format": "txt", "layout": "each", "path": str(out)}
    response = post(client, body)
    assert error(response) == (500, "EXPORT_WRITE_FAILED")
    assert "책 2화.txt" in response.json()["message"]
    # The first chapter's new file went again; the user's own file stays.
    assert [p.name for p in out.iterdir()] == ["책 1화.txt"]
    assert (out / "책 1화.txt").read_text(encoding="utf-8") == "내 파일"


@pytest.mark.parametrize(
    ("name", "safe"),
    [
        ("이름 없는 기사의 노래", "이름 없는 기사의 노래"),
        ('검: "피"의/노래?', "검 피 의 노래"),
        ("끝은...  ", "끝은"),
        ("CON", "_CON"),
        ("...", "_"),
    ],
)
def test_file_names_windows_takes(name: str, safe: str) -> None:
    assert export.safe_name(name) == safe
