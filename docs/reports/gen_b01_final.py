# -*- coding: utf-8 -*-
"""Generate the FINAL B01 implementation report as a .docx (Arabic, RTL)
by converting docs/reports/B01-implementation.md. Untracked output:
do NOT commit the .docx (same as the interim report)."""
import re
from docx import Document
from docx.shared import Pt
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.enum.table import WD_TABLE_ALIGNMENT

SRC = "/home/hatch/workspace/nattafiq/docs/reports/B01-implementation.md"
OUT = "/home/hatch/workspace/nattafiq/docs/reports/B01-implementation-report.docx"

doc = Document()
doc.core_properties.title = "Nattafiq — B01 Implementation Report (Final)"

style = doc.styles["Normal"]
style.font.name = "Calibri"
style.font.size = Pt(12)
style.paragraph_format.space_after = Pt(6)


def add_runs(par, text):
    """Add text with **bold** segments as bold runs; strip `code` ticks."""
    text = text.replace("`", "")
    parts = re.split(r"(\*\*[^*]+\*\*)", text)
    for part in parts:
        if not part:
            continue
        if part.startswith("**") and part.endswith("**") and len(part) > 4:
            run = par.add_run(part[2:-2])
            run.bold = True
        else:
            par.add_run(part)


def para(text, size=None, align=WD_ALIGN_PARAGRAPH.RIGHT, bold=False):
    par = doc.add_paragraph()
    par.alignment = align
    if bold:
        run = par.add_run(text.replace("**", "").replace("`", ""))
        run.bold = True
        if size:
            run.font.size = Pt(size)
    else:
        add_runs(par, text)
        if size:
            for run in par.runs:
                run.font.size = Pt(size)
    return par


def heading(text, level):
    par = doc.add_heading(level=level)
    par.alignment = WD_ALIGN_PARAGRAPH.RIGHT
    run = par.add_run(text.replace("**", "").replace("`", ""))
    run.bold = True
    return par


def bullet(text):
    par = doc.add_paragraph(style="List Bullet")
    par.alignment = WD_ALIGN_PARAGRAPH.RIGHT
    add_runs(par, text)
    return par


def table(headers, rows):
    t = doc.add_table(rows=1, cols=len(headers))
    t.style = "Table Grid"
    t.alignment = WD_TABLE_ALIGNMENT.CENTER
    hdr = t.rows[0].cells
    for i, htxt in enumerate(headers):
        hdr[i].text = ""
        par = hdr[i].paragraphs[0]
        par.alignment = WD_ALIGN_PARAGRAPH.RIGHT
        run = par.add_run(htxt.replace("**", "").replace("`", ""))
        run.bold = True
    for row in rows:
        cells = t.add_row().cells
        for i, val in enumerate(row):
            cells[i].text = ""
            par = cells[i].paragraphs[0]
            par.alignment = WD_ALIGN_PARAGRAPH.RIGHT
            add_runs(par, val)
    doc.add_paragraph()
    return t


def parse_table(lines, i):
    """Parse a markdown table starting at lines[i]; return (headers, rows, next_i)."""
    def split_row(line):
        return [c.strip() for c in line.strip().strip("|").split("|")]
    headers = split_row(lines[i])
    i += 1
    if i < len(lines) and re.match(r"^\s*\|?[\s:|-]+\|?\s*$", lines[i]):
        i += 1  # separator row
    rows = []
    while i < len(lines) and lines[i].strip().startswith("|"):
        rows.append(split_row(lines[i]))
        i += 1
    return headers, rows, i


with open(SRC, encoding="utf-8") as f:
    lines = f.read().splitlines()

i = 0
in_code = False
while i < len(lines):
    line = lines[i]
    stripped = line.strip()
    if stripped.startswith("```"):
        in_code = not in_code
        i += 1
        continue
    if in_code:
        if stripped:
            para(stripped, size=10, align=WD_ALIGN_PARAGRAPH.LEFT)
        i += 1
        continue
    if not stripped:
        i += 1
        continue
    if stripped.startswith("|"):
        headers, rows, i = parse_table(lines, i)
        table(headers, rows)
        continue
    m = re.match(r"^(#{1,3})\s+(.*)$", stripped)
    if m:
        heading(m.group(2), len(m.group(1)))
        i += 1
        continue
    if stripped.startswith("- "):
        bullet(stripped[2:])
        i += 1
        continue
    if re.match(r"^\d+\.\s+", stripped):
        bullet(re.sub(r"^\d+\.\s+", "", stripped))
        i += 1
        continue
    if stripped.startswith("> "):
        para(stripped[2:], size=11)
        i += 1
        continue
    para(stripped)
    i += 1

doc.save(OUT)
print("saved:", OUT)
