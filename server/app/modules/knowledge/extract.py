import csv
from io import BytesIO, StringIO
import re
from zipfile import ZipFile
from xml.etree import ElementTree

from openpyxl import load_workbook
from pypdf import PdfReader

SUPPORTED = {".txt", ".md", ".csv", ".xlsx", ".pdf", ".docx"}
MAX_BYTES = 10 * 1024 * 1024


def table_passages(rows, label):
    headers = None
    for number, cells in enumerate(rows, 1):
        values = [str(cell).strip() if cell is not None else "" for cell in cells]
        if not any(values):
            continue
        if headers is None:
            headers = values
            continue
        fields = [
            f"{(headers[index] if index < len(headers) else '') or f'Column {index + 1}'}: {value}"
            for index, value in enumerate(values) if value
        ]
        yield f"{label} row {number}", f"{label} | " + " | ".join(fields)


def extract(suffix, data):
    if suffix == ".pdf":
        for number, page in enumerate(PdfReader(BytesIO(data)).pages, 1):
            yield f"Page {number}", page.extract_text() or ""
    elif suffix in {".xlsx", ".docx"}:
        with ZipFile(BytesIO(data)) as archive:
            if sum(item.file_size for item in archive.infolist()) > 40 * 1024 * 1024:
                raise ValueError("Expanded document exceeds the indexing limit.")
            if suffix == ".docx":
                namespace = {"w": "http://schemas.openxmlformats.org/wordprocessingml/2006/main"}
                content = ElementTree.fromstring(archive.read("word/document.xml"))
                for number, paragraph in enumerate(content.findall(".//w:p", namespace), 1):
                    yield f"Paragraph {number}", "".join(node.text or "" for node in paragraph.findall(".//w:t", namespace))
                return
        workbook = load_workbook(BytesIO(data), read_only=True, data_only=True, keep_links=False)
        try:
            for sheet in workbook:
                yield from table_passages(sheet.values, sheet.title)
        finally:
            workbook.close()
    else:
        text = data.decode("utf-8-sig")
        if suffix == ".csv":
            yield from table_passages(csv.reader(StringIO(text)), "CSV")
        else:
            for number, paragraph in enumerate(re.split(r"\n[ \t]*\n", text), 1):
                yield f"Paragraph {number}", paragraph


def passages(suffix, data):
    result = []
    for location, text in extract(suffix, data):
        words = text.split()
        for start in range(0, len(words), 130):
            result.append({"location": location, "text": " ".join(words[start:start + 150])[:2500]})
            if len(result) == 500:
                return result
    return result
