"""Extract text from the two Triumph PDFs into chunked JSON files.

Run locally once. Output:
  data/service-manual.json
  data/owners-handbook.json
  data/manifest.json

Each chunk:
  { "id": "sm-p042-c1", "doc": "service-manual", "page": 42, "text": "..." }

Pages are split into ~700-char chunks on sentence boundaries so the retrieval
hits stay focused.
"""

from __future__ import annotations

import json
import re
import sys
from pathlib import Path

from pypdf import PdfReader

CHUNK_TARGET = 700
CHUNK_MAX = 1100
CHUNK_OVERLAP_SENTENCES = 1

SOURCES = [
    {
        "doc_id": "service-manual",
        "title": "Service Manual (Trident 900, T300)",
        "path": r"C:\Users\klingspor\OneDrive\Dokumente\Motorrad\Triumph\ServiceManual_T300_Triumph_Trident900_v2_OCR.pdf",
        "id_prefix": "sm",
    },
    {
        "doc_id": "owners-handbook",
        "title": "Owner's Handbook (Trident 900)",
        "path": r"C:\Users\klingspor\OneDrive\Dokumente\Motorrad\Triumph\Triumph T300 Owners Handbook.pdf",
        "id_prefix": "oh",
    },
]


def clean_page_text(raw: str) -> str:
    # Collapse hyphenated line breaks: "exam-\nple" -> "example"
    text = re.sub(r"-\n(\w)", r"\1", raw)
    # Join soft line breaks inside paragraphs
    text = re.sub(r"(?<![\.\!\?:;])\n(?!\n)", " ", text)
    # Normalise whitespace
    text = re.sub(r"[ \t]+", " ", text)
    text = re.sub(r"\n{3,}", "\n\n", text)
    return text.strip()


def split_sentences(text: str) -> list[str]:
    # Lightweight sentence splitter; good enough for retrieval.
    parts = re.split(r"(?<=[\.\!\?])\s+(?=[A-Z0-9])", text)
    return [p.strip() for p in parts if p.strip()]


def chunk_page(text: str, page_no: int, prefix: str) -> list[dict]:
    if not text:
        return []
    sentences = split_sentences(text)
    if not sentences:
        return []

    chunks: list[dict] = []
    buf: list[str] = []
    buf_len = 0
    chunk_idx = 0

    def flush():
        nonlocal buf, buf_len, chunk_idx
        if not buf:
            return
        body = " ".join(buf).strip()
        if body:
            chunks.append(
                {
                    "id": f"{prefix}-p{page_no:04d}-c{chunk_idx}",
                    "page": page_no,
                    "text": body,
                }
            )
            chunk_idx += 1
        # carry the last sentence for context overlap
        if CHUNK_OVERLAP_SENTENCES and len(buf) > CHUNK_OVERLAP_SENTENCES:
            buf = buf[-CHUNK_OVERLAP_SENTENCES:]
            buf_len = sum(len(s) + 1 for s in buf)
        else:
            buf = []
            buf_len = 0

    for sentence in sentences:
        if buf_len + len(sentence) > CHUNK_MAX and buf:
            flush()
        buf.append(sentence)
        buf_len += len(sentence) + 1
        if buf_len >= CHUNK_TARGET:
            flush()

    if buf:
        flush()

    return chunks


def extract_pdf(source: dict, out_dir: Path) -> dict:
    path = Path(source["path"])
    if not path.exists():
        raise SystemExit(f"PDF not found: {path}")

    print(f"Reading {path.name} ...", flush=True)
    reader = PdfReader(str(path))
    page_count = len(reader.pages)

    chunks: list[dict] = []
    for page_no, page in enumerate(reader.pages, start=1):
        try:
            raw = page.extract_text() or ""
        except Exception as exc:
            print(f"  page {page_no}: extraction failed: {exc}", file=sys.stderr)
            raw = ""
        text = clean_page_text(raw)
        page_chunks = chunk_page(text, page_no, source["id_prefix"])
        for c in page_chunks:
            c["doc"] = source["doc_id"]
        chunks.extend(page_chunks)
        if page_no % 50 == 0:
            print(f"  {page_no}/{page_count} pages, {len(chunks)} chunks so far", flush=True)

    out_path = out_dir / f"{source['doc_id']}.json"
    payload = {
        "doc": source["doc_id"],
        "title": source["title"],
        "pages": page_count,
        "chunks": chunks,
    }
    out_path.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
    size_kb = out_path.stat().st_size / 1024
    print(f"  wrote {out_path} ({len(chunks)} chunks, {size_kb:.0f} KB)")
    return {
        "doc": source["doc_id"],
        "title": source["title"],
        "pages": page_count,
        "chunks": len(chunks),
        "file": f"data/{source['doc_id']}.json",
    }


def main() -> None:
    out_dir = Path(__file__).resolve().parent.parent / "data"
    out_dir.mkdir(exist_ok=True)
    manifest = [extract_pdf(src, out_dir) for src in SOURCES]
    (out_dir / "manifest.json").write_text(
        json.dumps({"documents": manifest}, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )
    print(f"\nManifest: {out_dir / 'manifest.json'}")


if __name__ == "__main__":
    main()
