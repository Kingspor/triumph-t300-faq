# Triumph Trident 900 — Knowledge Tool

A small, mobile-first, fully static web app for asking questions against the
Triumph Trident 900 **Service Manual** (T300, 410 pages) and **Owner's
Handbook** (65 pages). Designed to run on GitHub Pages so it's reachable from
your phone in the garage.

- 🔍 BM25 retrieval in the browser (no server, no tracking)
- 🤖 Grounded answers via **Google Gemini** (free tier, your own API key)
- 📄 Every fact links back to the source page in the manual
- 🌓 Mobile-first UI, dark mode, works offline once loaded (except the LLM
  call)

## How it works

1. Both PDFs are extracted to JSON chunks once, locally
   (`data/service-manual.json`, `data/owners-handbook.json`).
2. The browser loads those chunks and builds a [MiniSearch](https://lucaong.github.io/minisearch/)
   BM25 index.
3. When you ask a question, the top 6 matching passages are sent to the
   Gemini API together with your question. Gemini answers in plain English
   and cites passages as `[1]`, `[2]`, … — tap a citation to read the
   original passage with page number.

The PDFs themselves are **never** committed; only the extracted text travels
to the repo (~1 MB compressed).

## Running locally

The app is plain HTML/CSS/JS — open `index.html` over a static server:

```bash
# any static server will do
python3 -m http.server 8000
# then open http://localhost:8000
```

(Open the file directly via `file://` works for most things but `fetch()`
of `data/*.json` requires a server.)

## Deploying to GitHub Pages

1. Create a new repository on GitHub (private or public).
2. Push this directory to `main`:

   ```bash
   git remote add origin git@github.com:<your-user>/<repo>.git
   git push -u origin main
   ```

3. On GitHub: **Settings → Pages → Source: Deploy from a branch →
   Branch: `main` / `/ (root)`**.
4. Wait ~30 s. Open `https://<your-user>.github.io/<repo>/` on your phone
   and add it to the home screen.

## Setting up the Gemini API key (one-time, free)

1. Go to <https://aistudio.google.com/app/apikey> and sign in with a Google
   account.
2. Click *Create API key*. Copy the value.
3. On the first visit to the app, paste the key into the onboarding card and
   hit *Save*. It is stored only in your browser's `localStorage`. Clear it
   any time from the ⚙️ Settings dialog.

The default model is `gemini-2.5-flash`, which is on Google's free tier at
the time of writing. You can switch to another flash model in Settings —
`gemini-2.5-flash-lite` has the most generous quota if you hit limits.

## Updating the source data

Re-run the extraction whenever the PDFs change:

```bash
# Service Manual (already has an OCR text layer)
py scripts/extract_pdfs.py

# Owner's Handbook (scanned PDF — needs Tesseract OCR)
py scripts/ocr_handbook.py
```

Requirements:

- Python 3.10+
- `pip install pypdf pytesseract pypdfium2 Pillow`
- Tesseract binary on Windows:
  `winget install UB-Mannheim.TesseractOCR`

Update the `SOURCES`/`PDF_PATH` constants at the top of the scripts if the
PDFs live elsewhere on your machine.

## Project layout

```
.
├── index.html              # mobile-first UI
├── app.js                  # retrieval + Gemini call + rendering
├── style.css               # styling, dark mode, safe-area aware
├── data/
│   ├── manifest.json       # list of indexed documents
│   ├── service-manual.json # 1255 chunks across 410 pages
│   └── owners-handbook.json # 221 chunks across 65 pages
├── scripts/
│   ├── extract_pdfs.py     # pypdf-based extractor (text PDFs)
│   └── ocr_handbook.py     # Tesseract OCR pass (scanned PDFs)
└── README.md
```

## Privacy & limits

- Your Gemini API key never leaves your browser — it's sent directly from
  your browser to `generativelanguage.googleapis.com`. No proxy, no logging.
- Free tier: ~15 requests per minute, 1500 per day (subject to change by
  Google). More than enough for personal garage use.
- The OCR pass on the Owner's Handbook is not perfect. If you see strange
  characters, check the original PDF for the canonical wording.
