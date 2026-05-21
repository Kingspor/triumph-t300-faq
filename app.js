/* Triumph Trident 900 – Knowledge Tool
 *
 * Pure client-side: loads chunked JSON, runs MiniSearch BM25 retrieval,
 * sends top hits + question to Gemini for a grounded answer with [n]
 * citations that link back to the source passages.
 */

const LS_KEY = "ttkb.geminiKey";
const LS_MODEL = "ttkb.geminiModel";
const DEFAULT_MODEL = "gemini-2.5-flash";
const TOP_K = 6;            // unique pages sent to the model
const SNIPPET_LEN = 300;    // characters shown in the source preview

const $ = (sel) => document.querySelector(sel);

const pageKey = (doc, page) => `${doc}|${page}`;

const state = {
  miniSearch: null,
  chunks: new Map(),  // id -> chunk
  pages: new Map(),   // "doc|page" -> { key, doc, page, text: full page }
  docs: new Map(),    // doc_id -> { title, pages }
  lastSources: [],
};

// ---------- small helpers ----------

function setStatus(msg, mode) {
  const el = $("#status");
  el.textContent = msg || "";
  el.className = "status" + (mode ? " " + mode : "");
}

function showCard(id, visible) {
  const el = document.getElementById(id);
  if (!el) return;
  el.hidden = !visible;
}

function escapeHtml(s) {
  return s.replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[c]);
}

function docLabel(docId) {
  if (docId === "service-manual") return "Service Manual";
  if (docId === "owners-handbook") return "Owner's Handbook";
  return docId;
}

// ---------- API key handling ----------

function getKey() { return localStorage.getItem(LS_KEY) || ""; }
function setKey(v) {
  if (v) localStorage.setItem(LS_KEY, v.trim());
  else localStorage.removeItem(LS_KEY);
  refreshOnboarding();
}
function getModel() { return localStorage.getItem(LS_MODEL) || DEFAULT_MODEL; }
function setModel(v) { localStorage.setItem(LS_MODEL, v); }

function refreshOnboarding() {
  const hasKey = !!getKey();
  showCard("onboarding", !hasKey);
  $("#ask-btn").disabled = !hasKey;
  if (!hasKey) {
    setStatus("Set your Gemini API key to start asking questions.", "");
  } else if ($("#status").textContent.startsWith("Set your")) {
    setStatus("");
  }
}

// ---------- index loading ----------

async function loadIndex() {
  setStatus("Loading manual index…", "busy");
  try {
    const manifest = await fetch("data/manifest.json").then((r) => r.json());

    const docs = await Promise.all(
      manifest.documents.map((d) => fetch(d.file).then((r) => r.json()))
    );

    const allChunks = [];
    for (const doc of docs) {
      state.docs.set(doc.doc, { title: doc.title, pages: doc.pages });
      for (const c of doc.chunks) {
        state.chunks.set(c.id, c);
        allChunks.push(c);
      }
    }

    state.miniSearch = new MiniSearch({
      idField: "id",
      fields: ["text"],
      storeFields: ["doc", "page"],
      searchOptions: {
        boost: { text: 1 },
        prefix: true,
        fuzzy: 0.15,
        combineWith: "AND",
      },
    });
    state.miniSearch.addAll(allChunks);

    // Build per-page concatenations: chunks are useful for retrieval scoring,
    // but the LLM needs the whole page so labels and values stay together when
    // the source PDF is a multi-column table.
    const chunksByPage = new Map();
    for (const c of allChunks) {
      const k = pageKey(c.doc, c.page);
      let arr = chunksByPage.get(k);
      if (!arr) { arr = []; chunksByPage.set(k, arr); }
      arr.push(c);
    }
    for (const [k, arr] of chunksByPage) {
      state.pages.set(k, {
        key: k,
        doc: arr[0].doc,
        page: arr[0].page,
        text: arr.map((c) => c.text).join("\n\n"),
      });
    }

    const stats = manifest.documents
      .map((d) => `${docLabel(d.doc)}: ${d.pages} pages`)
      .join(" · ");
    $("#index-stats").textContent = `${allChunks.length} passages · ${stats}`;
    setStatus("");
  } catch (err) {
    console.error(err);
    setStatus("Could not load the manual index. Check the data/ folder is deployed.", "error");
  }
}

// ---------- retrieval ----------

function retrieve(query, useSM, useOH) {
  if (!state.miniSearch) return [];
  const docFilter = new Set();
  if (useSM) docFilter.add("service-manual");
  if (useOH) docFilter.add("owners-handbook");

  const hits = state.miniSearch.search(query, {
    filter: (r) => docFilter.has(r.doc),
  });

  // Group hits by page; keep the best chunk score per page. Returning the
  // whole page rather than the best-matching chunk avoids the case where a
  // spec-table page splits labels (one chunk) from values (the next chunk).
  const bestPerPage = new Map();
  for (const h of hits) {
    const k = pageKey(h.doc, h.page);
    const prev = bestPerPage.get(k);
    if (prev === undefined || prev < h.score) bestPerPage.set(k, h.score);
  }
  return [...bestPerPage.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, TOP_K)
    .map(([k, score]) => ({ ...state.pages.get(k), score }));
}

// ---------- Gemini call ----------

function buildPrompt(question, hits) {
  const sourcesBlock = hits
    .map((h, i) => {
      const label = docLabel(h.doc);
      return `[${i + 1}] ${label}, page ${h.page}\n${h.text}`;
    })
    .join("\n\n---\n\n");

  return [
    {
      role: "user",
      parts: [
        {
          text:
`You are an experienced Triumph Trident 900 mechanic talking to the
owner in the workshop. Answer in a friendly, matter-of-fact way — like
you would explain things to someone who is about to wrench on their own
bike. Get straight to the point.

NO FLUFF — strict rules:
- No greeting, no opener. Do NOT start with "Hey", "Hi there", "Good
  to see you", "Sure thing", "Of course", "Great question", or any
  variant.
- No motivational filler ("knowing your specs is half the battle",
  "that's a decent range for longer rides", "don't push it too far",
  "good to stick to the recommended fuel", etc.). Just the facts.
- No closing offer like "let me know if you need anything else",
  "hope this helps", "happy wrenching". Stop when the answer ends.
- Skip rhetorical commentary on the numbers themselves.

GROUNDING (non-negotiable):
- Every specification, torque, capacity, clearance, fluid type, part
  number, or procedure step MUST be quoted from the source passages.
  Never invent or guess numbers. If a fact isn't in the sources, say so
  plainly instead of making something up.
- Your own mechanic's intuition is welcome for *context* — why a step
  matters, common pitfalls, safety warnings, how things fit together.
  Just don't dress up unsourced numbers as facts.

ANSWER STYLE — be helpful, not stingy:
- Be generous with related context from the same page. If the user
  asks about one spec, proactively mention the closely related specs
  that sit next to it in the manual (e.g. for fuel tank capacity, also
  share reserve capacity, low-fuel warning threshold, and recommended
  fuel type). The user is in the garage — give them the full picture
  for the job, not just the literal word they asked for.
- Bullet points or short paragraphs both fine — pick what reads best
  for the question. A spec lookup is usually a small bullet list; a
  procedure is usually a numbered walkthrough.
- Use units exactly as written (Nm, mm, °C, Litres, Imp gal, RON,
  etc.). Quote part numbers and fluid/oil designations verbatim.
- Cite every sourced fact with [n], e.g. [1] or [1][3].

MULTI-COLUMN SPEC TABLES:
Some source pages are spec tables listing several Triumph models
side-by-side. Labels appear first, then the values for each model in
the same order the model headers are listed at the top of the page
(e.g. "TRIDENT/SPRINT 900   TRIDENT 750" means the first values block
belongs to the 900, the second to the 750). Match labels to values by
position, and ALWAYS pick the Trident 900 column — never Daytona,
Trophy, Tiger, Thunderbird, or other variants.

---- SOURCES ----
${sourcesBlock}
---- END SOURCES ----

QUESTION: ${question}

ANSWER:`,
        },
      ],
    },
  ];
}

async function callGemini(question, hits) {
  const key = getKey();
  const model = getModel();
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
    model
  )}:generateContent?key=${encodeURIComponent(key)}`;

  const body = {
    contents: buildPrompt(question, hits),
    generationConfig: {
      temperature: 0.3,
      topP: 0.95,
      maxOutputTokens: 2048,
    },
    safetySettings: [
      { category: "HARM_CATEGORY_HARASSMENT", threshold: "BLOCK_NONE" },
      { category: "HARM_CATEGORY_HATE_SPEECH", threshold: "BLOCK_NONE" },
      { category: "HARM_CATEGORY_SEXUALLY_EXPLICIT", threshold: "BLOCK_NONE" },
      { category: "HARM_CATEGORY_DANGEROUS_CONTENT", threshold: "BLOCK_NONE" },
    ],
  };

  const resp = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

  if (!resp.ok) {
    const errBody = await resp.text();
    let msg = `Gemini error ${resp.status}`;
    try {
      const j = JSON.parse(errBody);
      msg += `: ${j.error?.message || ""}`;
    } catch { msg += `: ${errBody.slice(0, 200)}`; }
    throw new Error(msg);
  }

  const data = await resp.json();
  const text = data.candidates?.[0]?.content?.parts?.map((p) => p.text).join("") || "";
  if (!text) throw new Error("Gemini returned an empty answer.");
  return text.trim();
}

// ---------- rendering ----------

function renderAnswer(text, sources) {
  state.lastSources = sources;
  const answerEl = $("#answer");

  // 1) Escape HTML in the raw LLM text first — neutralises any <script> or
  //    other tags the model might emit. Markdown punctuation (*, _, [, etc.)
  //    survives escaping intact.
  // 2) Run marked over the escaped text to turn **bold**, lists, paragraphs
  //    into real HTML. Falls back to the escaped text if marked failed to load.
  // 3) Replace [n] / [n,m] / [n][m] citation patterns with clickable sups.
  const escaped = escapeHtml(text);
  const rendered = (typeof marked !== "undefined" && marked.parse)
    ? marked.parse(escaped, { breaks: true, gfm: true })
    : escaped;
  const html = rendered.replace(/\[(\d+(?:\s*,\s*\d+)*)\]/g, (_, group) => {
    const nums = group.split(",").map((n) => n.trim());
    return nums
      .map((n) => `<sup class="cite" data-n="${n}" tabindex="0" role="button" aria-label="Source ${n}">[${n}]</sup>`)
      .join("");
  });
  answerEl.innerHTML = html;

  const list = $("#sources");
  list.innerHTML = "";
  sources.forEach((s, i) => {
    const li = document.createElement("li");
    const snippet = s.text.length > SNIPPET_LEN ? s.text.slice(0, SNIPPET_LEN) + "…" : s.text;
    li.innerHTML = `
      <button data-key="${escapeHtml(s.key)}">
        <span class="src-tag">[${i + 1}]</span>
        <span class="src-page">${escapeHtml(docLabel(s.doc))} · p.${s.page}</span>
        <span class="src-snippet">${escapeHtml(snippet)}</span>
      </button>`;
    list.appendChild(li);
  });

  showCard("answer-card", true);
  showCard("passage-card", false);
  showCard("empty-state", false);
}

function showPassage(key) {
  const p = state.pages.get(key);
  if (!p) return;
  $("#passage-title").textContent = `${docLabel(p.doc)} — page ${p.page}`;
  $("#passage-meta").textContent = "";
  $("#passage-body").textContent = p.text;
  showCard("passage-card", true);
  window.scrollTo({ top: 0, behavior: "smooth" });
}

function showPassageByNumber(n) {
  const idx = parseInt(n, 10) - 1;
  const src = state.lastSources[idx];
  if (src) showPassage(src.key);
}

// ---------- ask flow ----------

async function ask(question) {
  const useSM = $("#use-sm").checked;
  const useOH = $("#use-oh").checked;
  if (!useSM && !useOH) {
    setStatus("Select at least one document to search.", "error");
    return;
  }
  if (!getKey()) {
    setStatus("Add your Gemini API key first.", "error");
    refreshOnboarding();
    return;
  }

  setStatus("Searching the manuals…", "busy");
  const hits = retrieve(question, useSM, useOH);
  if (hits.length === 0) {
    setStatus("No relevant passages found. Try different keywords.", "error");
    showCard("answer-card", false);
    return;
  }

  setStatus(`Asking Gemini with ${hits.length} passages…`, "busy");
  try {
    const answer = await callGemini(question, hits);
    renderAnswer(answer, hits);
    setStatus("");
  } catch (err) {
    console.error(err);
    setStatus(err.message || "Something went wrong.", "error");
  }
}

// ---------- wiring ----------

function bindEvents() {
  $("#ask-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const q = $("#question").value.trim();
    if (!q) return;
    ask(q);
  });

  $("#question").addEventListener("keydown", (e) => {
    // Ctrl/Cmd+Enter submits
    if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
      e.preventDefault();
      $("#ask-form").requestSubmit();
    }
  });

  document.querySelectorAll(".suggestion").forEach((b) => {
    b.addEventListener("click", () => {
      const q = b.getAttribute("data-q");
      $("#question").value = q;
      ask(q);
    });
  });

  $("#api-key-save").addEventListener("click", (e) => {
    e.preventDefault();
    const v = $("#api-key-input").value.trim();
    if (!v) return;
    setKey(v);
    $("#api-key-input").value = "";
    setStatus("API key saved.", "");
  });

  // settings dialog
  const dialog = $("#settings-dialog");
  $("#settings-btn").addEventListener("click", () => {
    $("#settings-key").value = getKey();
    $("#settings-model").value = getModel();
    if (typeof dialog.showModal === "function") dialog.showModal();
  });
  $("#settings-key-save").addEventListener("click", (e) => {
    e.preventDefault();
    setKey($("#settings-key").value.trim());
    setModel($("#settings-model").value);
    setStatus("Settings saved.", "");
    dialog.close();
  });
  $("#settings-clear").addEventListener("click", () => {
    setKey("");
    $("#settings-key").value = "";
    setStatus("API key cleared.", "");
  });

  $("#passage-close").addEventListener("click", () => {
    showCard("passage-card", false);
    $("#answer-card").scrollIntoView({ behavior: "smooth", block: "start" });
  });

  // citation clicks + source list
  $("#answer").addEventListener("click", (e) => {
    const t = e.target.closest("sup.cite");
    if (t) showPassageByNumber(t.dataset.n);
  });
  $("#answer").addEventListener("keydown", (e) => {
    if ((e.key === "Enter" || e.key === " ") && e.target.matches("sup.cite")) {
      e.preventDefault();
      showPassageByNumber(e.target.dataset.n);
    }
  });
  $("#sources").addEventListener("click", (e) => {
    const t = e.target.closest("button[data-key]");
    if (t) showPassage(t.dataset.key);
  });
}

// ---------- boot ----------

(async function main() {
  if (typeof MiniSearch === "undefined") {
    setStatus("Failed to load MiniSearch library (offline?).", "error");
    return;
  }
  bindEvents();
  refreshOnboarding();
  await loadIndex();
})();
