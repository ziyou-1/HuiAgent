#!/usr/bin/env python3
"""HuiAgent Office bridge. Reads one JSON request from stdin and writes JSON to stdout."""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
import tempfile
import zipfile
from pathlib import Path
from typing import Any


def fail(message: str) -> None:
    raise RuntimeError(message)


def document_kind(path: Path) -> str:
    suffix = path.suffix.lower()
    if suffix == ".docx":
        return "docx"
    if suffix == ".xlsx":
        return "xlsx"
    if suffix == ".pptx":
        return "pptx"
    if suffix == ".pdf":
        return "pdf"
    fail(f"不支持的 Office 文件类型：{suffix or '(无扩展名)'}")


def inspect(path: Path) -> dict[str, Any]:
    kind = document_kind(path)
    if not path.is_file():
        fail("文件不存在")
    result: dict[str, Any] = {
        "path": str(path),
        "kind": kind,
        "size": path.stat().st_size,
    }
    if kind == "pdf":
        import pypdf

        reader = pypdf.PdfReader(str(path))
        result["pages"] = len(reader.pages)
        result["title"] = (reader.metadata.title if reader.metadata else "") or ""
        return result
    if kind == "docx":
        from docx import Document

        document = Document(str(path))
        result["paragraphs"] = len(document.paragraphs)
        result["tables"] = len(document.tables)
        result["title"] = next(
            (p.text.strip() for p in document.paragraphs if p.text.strip()), ""
        )
        return result
    if kind == "xlsx":
        from openpyxl import load_workbook

        workbook = load_workbook(str(path), read_only=True, data_only=True)
        result["sheets"] = workbook.sheetnames
        result["sheetCount"] = len(workbook.sheetnames)
        workbook.close()
        return result
    from pptx import Presentation

    presentation = Presentation(str(path))
    result["slides"] = len(presentation.slides)
    result["title"] = ""
    if presentation.slides:
        first = presentation.slides[0]
        for shape in first.shapes:
            if getattr(shape, "has_text_frame", False) and shape.text.strip():
                result["title"] = shape.text.strip()[:200]
                break
    return result


def read_document(path: Path, request: dict[str, Any]) -> dict[str, Any]:
    kind = document_kind(path)
    max_chars = int(request.get("maxChars", 100_000))
    if kind == "pdf":
        import pdfplumber

        start = max(1, int(request.get("start", 1)))
        end = int(request.get("end", 0))
        pages: list[dict[str, Any]] = []
        with pdfplumber.open(str(path)) as pdf:
            final = min(len(pdf.pages), end or len(pdf.pages))
            for index in range(start - 1, final):
                text = pdf.pages[index].extract_text() or ""
                pages.append({"page": index + 1, "text": text[:max_chars]})
        return {"kind": kind, "pages": pages}
    if kind == "docx":
        from docx import Document

        document = Document(str(path))
        paragraphs = [
            {"index": index + 1, "text": paragraph.text}
            for index, paragraph in enumerate(document.paragraphs)
            if paragraph.text.strip()
        ]
        tables = []
        for index, table in enumerate(document.tables):
            tables.append(
                {
                    "index": index + 1,
                    "rows": [
                        [cell.text for cell in row.cells] for row in table.rows[:200]
                    ],
                }
            )
        return {"kind": kind, "paragraphs": paragraphs, "tables": tables}
    if kind == "xlsx":
        from openpyxl import load_workbook

        workbook = load_workbook(str(path), read_only=True, data_only=True)
        target = str(request.get("sheet", ""))
        sheets = []
        for name in workbook.sheetnames:
            if target and name != target:
                continue
            sheet = workbook[name]
            rows = []
            for row in sheet.iter_rows(values_only=True):
                rows.append(["" if value is None else value for value in row])
                if len(rows) >= 1000:
                    break
            sheets.append({"name": name, "rows": rows})
        workbook.close()
        return {"kind": kind, "sheets": sheets}
    from pptx import Presentation

    presentation = Presentation(str(path))
    slides = []
    for index, slide in enumerate(presentation.slides):
        texts = []
        for shape in slide.shapes:
            if getattr(shape, "has_text_frame", False):
                text = shape.text.strip()
                if text:
                    texts.append(text)
        slides.append({"index": index + 1, "text": "\n".join(texts)})
    return {"kind": kind, "slides": slides}


def create_document(path: Path, request: dict[str, Any]) -> dict[str, Any]:
    kind = str(request.get("kind", "")).lower()
    path.parent.mkdir(parents=True, exist_ok=True)
    if kind == "docx":
        from docx import Document

        document = Document()
        title = str(request.get("title", "")).strip()
        if title:
            document.add_heading(title, level=0)
        content = str(request.get("content", ""))
        for block in content.split("\n\n"):
            lines = [line.rstrip() for line in block.splitlines()]
            if not lines:
                continue
            for line in lines:
                if line.startswith("# "):
                    document.add_heading(line[2:].strip(), level=1)
                elif line.startswith("## "):
                    document.add_heading(line[3:].strip(), level=2)
                elif line.strip():
                    document.add_paragraph(line.strip())
        document.save(str(path))
    elif kind == "xlsx":
        from openpyxl import Workbook

        workbook = Workbook()
        workbook.remove(workbook.active)
        sheets = request.get("sheets") or [{"name": "Sheet1", "rows": []}]
        for sheet_spec in sheets:
            sheet = workbook.create_sheet(str(sheet_spec.get("name", "Sheet1"))[:31])
            for row in sheet_spec.get("rows", []):
                sheet.append(list(row))
        workbook.save(str(path))
    elif kind == "pptx":
        from pptx import Presentation

        presentation = Presentation()
        for slide_spec in request.get("slides", []):
            slide = presentation.slides.add_slide(presentation.slide_layouts[1])
            slide.shapes.title.text = str(slide_spec.get("title", ""))
            body = slide.placeholders[1].text_frame
            body.clear()
            for index, bullet in enumerate(slide_spec.get("bullets", [])):
                paragraph = body.paragraphs[0] if index == 0 else body.add_paragraph()
                paragraph.text = str(bullet)
                paragraph.level = 0
        presentation.save(str(path))
    else:
        fail("创建仅支持 docx、xlsx 或 pptx")
    return {"path": str(path), "kind": kind}


def edit_document(path: Path, request: dict[str, Any]) -> dict[str, Any]:
    kind = document_kind(path)
    if kind == "docx":
        from docx import Document

        document = Document(str(path))
        for replacement in request.get("replacements", []):
            find = str(replacement.get("find", ""))
            replace = str(replacement.get("replace", ""))
            if not find:
                continue
            for paragraph in document.paragraphs:
                if find in paragraph.text:
                    paragraph.text = paragraph.text.replace(find, replace)
            for table in document.tables:
                for row in table.rows:
                    for cell in row.cells:
                        if find in cell.text:
                            cell.text = cell.text.replace(find, replace)
        for text in request.get("appendParagraphs", []):
            document.add_paragraph(str(text))
        document.save(str(path))
    elif kind == "xlsx":
        from openpyxl import load_workbook

        workbook = load_workbook(str(path))
        for cell in request.get("cells", []):
            sheet = workbook[str(cell.get("sheet", workbook.sheetnames[0]))]
            sheet[str(cell.get("cell", "A1"))] = cell.get("value")
        workbook.save(str(path))
    elif kind == "pptx":
        from pptx import Presentation

        presentation = Presentation(str(path))
        for slide_spec in request.get("appendSlides", []):
            slide = presentation.slides.add_slide(presentation.slide_layouts[1])
            slide.shapes.title.text = str(slide_spec.get("title", ""))
            body = slide.placeholders[1].text_frame
            body.clear()
            for index, bullet in enumerate(slide_spec.get("bullets", [])):
                paragraph = body.paragraphs[0] if index == 0 else body.add_paragraph()
                paragraph.text = str(bullet)
        presentation.save(str(path))
    else:
        fail("PDF 首版不支持直接编辑")
    return {"path": str(path), "kind": kind}


def find_soffice() -> str | None:
    candidates = [
        os.environ.get("HUIAGENT_LIBREOFFICE_PATH"),
        r"C:\Program Files\LibreOffice\program\soffice.exe",
        r"C:\Program Files (x86)\LibreOffice\program\soffice.exe",
    ]
    for candidate in candidates:
        if candidate and Path(candidate).is_file():
            return candidate
    return shutil.which("soffice")


def convert_to_pdf(path: Path, output_dir: Path) -> Path:
    soffice = find_soffice()
    if not soffice:
        fail("未安装 LibreOffice，无法转换或高保真渲染 Office 文件")
    output_dir.mkdir(parents=True, exist_ok=True)
    result = subprocess.run(
        [
            soffice,
            "--headless",
            "--convert-to",
            "pdf",
            "--outdir",
            str(output_dir),
            str(path),
        ],
        capture_output=True,
        text=True,
        timeout=120,
    )
    target = output_dir / f"{path.stem}.pdf"
    if result.returncode != 0 or not target.is_file():
        fail(
            f"LibreOffice 转换失败：{(result.stderr or result.stdout or '').strip()[:2000]}"
        )
    return target


def render_pdf(pdf_path: Path, output_dir: Path, page_number: int) -> Path:
    import pypdfium2 as pdfium

    output_dir.mkdir(parents=True, exist_ok=True)
    document = pdfium.PdfDocument(str(pdf_path))
    if page_number < 1 or page_number > len(document):
        fail(f"页码超出范围：{page_number}")
    page = document[page_number - 1]
    bitmap = page.render(scale=1.8)
    image = bitmap.to_pil()
    target = output_dir / f"{pdf_path.stem}-page-{page_number}.png"
    image.save(target)
    return target


def main() -> None:
    request = json.loads(sys.stdin.read() or "{}")
    action = str(request.get("action", ""))
    raw_path = request.get("path")
    if not raw_path:
        fail("缺少 path")
    path = Path(str(raw_path)).expanduser().resolve()
    if action == "inspect":
        result = inspect(path)
    elif action == "read":
        result = read_document(path, request)
    elif action == "create":
        result = create_document(path, request)
    elif action == "edit":
        result = edit_document(path, request)
    elif action in {"convert", "render"}:
        output_dir = Path(
            str(request.get("outputDir") or tempfile.mkdtemp(prefix="huiagent-office-"))
        ).resolve()
        kind = document_kind(path)
        if kind == "pdf":
            pdf_path = path
        else:
            pdf_path = convert_to_pdf(path, output_dir)
        if action == "convert":
            result = {"path": str(pdf_path), "kind": "pdf"}
        else:
            page_numbers = request.get("pages")
            if not isinstance(page_numbers, list) or not page_numbers:
                page_numbers = [1]
            rendered = [
                str(render_pdf(pdf_path, output_dir, int(page)))
                for page in page_numbers[:20]
            ]
            result = {"path": str(pdf_path), "images": rendered}
    else:
        fail(f"未知 Office 操作：{action}")
    print(
        json.dumps(
            {"ok": True, "result": result},
            ensure_ascii=False,
            default=str,
        )
    )


if __name__ == "__main__":
    try:
        main()
    except Exception as error:  # noqa: BLE001
        print(
            json.dumps(
                {"ok": False, "error": str(error)},
                ensure_ascii=False,
            )
        )
        sys.exit(1)
