"""OCR the Owner's Handbook (scanned PDF) and produce chunked JSON.

Run locally once. Uses pypdfium2 to rasterise pages, then Tesseract for OCR.
Writes data/owners-handbook.json with the same shape as extract_pdfs.py.
"""

from __future__ import annotations

import json
import os
import re
import sys
from pathlib import Path

import pypdfium2 as pdfium
import pytesseract
from PIL import Image

# Re-use chunking helpers from the sister script
sys.path.insert(0, str(Path(__file__).resolve().parent))
from extract_pdfs import chunk_page, clean_page_text  # noqa: E402

PDF_PATH = Path(
    r"C:\Users\klingspor\OneDrive\Dokumente\Motorrad\Triumph\Triumph T300 Owners Handbook.pdf"
)
OUT_PATH = Path(__file__).resolve().parent.parent / "data" / "owners-handbook.json"
MANIFEST_PATH = OUT_PATH.parent / "manifest.json"
DOC_ID = "owners-handbook"
TITLE = "Owner's Handbook (Trident 900)"
PREFIX = "oh"
DPI = 250  # 200-300 is the sweet spot for clean print scans
TESS_CMD = Path(os.environ.get("LOCALAPPDATA", "")) / "Programs" / "Tesseract-OCR" / "tesseract.exe"


def find_tesseract() -> str:
    if TESS_CMD.exists():
        return str(TESS_CMD)
    for candidate in [
        r"C:\Program Files\Tesseract-OCR\tesseract.exe",
        r"C:\Program Files (x86)\Tesseract-OCR\tesseract.exe",
    ]:
        if Path(candidate).exists():
            return candidate
    raise SystemExit("Tesseract binary not found. Install via 'winget install UB-Mannheim.TesseractOCR'.")


def main() -> None:
    if not PDF_PATH.exists():
        raise SystemExit(f"PDF not found: {PDF_PATH}")
    pytesseract.pytesseract.tesseract_cmd = find_tesseract()
    print(f"Using Tesseract at {pytesseract.pytesseract.tesseract_cmd}")

    print(f"Opening {PDF_PATH.name} ...")
    pdf = pdfium.PdfDocument(str(PDF_PATH))
    page_count = len(pdf)
    scale = DPI / 72.0

    chunks: list[dict] = []
    for page_no in range(1, page_count + 1):
        page = pdf[page_no - 1]
        try:
            bitmap = page.render(scale=scale, rotation=0)
            pil: Image.Image = bitmap.to_pil()
        finally:
            page.close()

        # Grayscale + slight upsizing helps Tesseract on print scans
        gray = pil.convert("L")
        raw = pytesseract.image_to_string(gray, lang="eng", config="--psm 4")
        text = clean_page_text(raw)
        page_chunks = chunk_page(text, page_no, PREFIX)
        for c in page_chunks:
            c["doc"] = DOC_ID
        chunks.extend(page_chunks)
        print(f"  page {page_no:2d}/{page_count}: {len(raw):5d} raw chars -> {len(page_chunks)} chunks", flush=True)

    pdf.close()

    payload = {
        "doc": DOC_ID,
        "title": TITLE,
        "pages": page_count,
        "chunks": chunks,
    }
    OUT_PATH.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
    size_kb = OUT_PATH.stat().st_size / 1024
    print(f"\nWrote {OUT_PATH} ({len(chunks)} chunks, {size_kb:.0f} KB)")

    # Update manifest with the now-real handbook entry
    if MANIFEST_PATH.exists():
        manifest = json.loads(MANIFEST_PATH.read_text(encoding="utf-8"))
    else:
        manifest = {"documents": []}
    docs = [d for d in manifest.get("documents", []) if d.get("doc") != DOC_ID]
    docs.append(
        {
            "doc": DOC_ID,
            "title": TITLE,
            "pages": page_count,
            "chunks": len(chunks),
            "file": f"data/{DOC_ID}.json",
        }
    )
    manifest["documents"] = docs
    MANIFEST_PATH.write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"Updated {MANIFEST_PATH}")


if __name__ == "__main__":
    main()
