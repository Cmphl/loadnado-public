// Intake for pasted tables, spreadsheet files and optional AI-assisted review.


import { parseDelimited, detectMapping, toReviewRows, mappingNote, unitsFromHeader, flagExclusions, looksLikeCargoTable } from '../core/import-table.js';
import { templateCsv, templateWorkbook, aiPrompt, extractFencedBlock } from '../core/intake-template.js';
import { buildXlsx } from '../core/xlsx.js';
import { toCanonLength, toCanonWeight } from '../core/units.js';
import { commitIntakeBatch, resolveGroup, commitPieces } from './commit.js';
import { setActiveGroup } from './session.js';
import { state, moveToStandby, subscribe, withAction } from '../core/state.js';
import { activePlanTab, planViewRevision } from '../core/plan-tabs.js';
import { confirmDialog } from './confirm.js';
import { getKey, getModel, onKeyChange, parseWithAI, mapTableWithAI, editRowsWithAI, itemsToReviewRows } from './ai.js';
import { readXlsx, rowsToTsv, isXlsxFile } from '../core/xlsx-read.js';
import { mountIntakeProfiles } from './intake-profiles.js';
import { MAX_IMPORT_PIECES } from '../core/intake-format.js';
import { perPieceWeight } from '../core/intake-profiles.js';

const TEMPLATE = `
  <h3 class="imp-title">Import cargo (paste, Excel/CSV, or AI)<button type="button" class="imp-expand" title="Open the importer in a large window">⤢ Expand</button></h3>
  <div class="imp-controls">
    <label>Dims <select class="imp-dim"><option value="cm">cm</option><option value="in">in</option><option value="mm">mm</option><option value="m">m</option></select></label>
    <label>Weight <select class="imp-wt"><option value="kg">kg</option><option value="lb">lb</option></select></label>
    <label>Weight is <select class="imp-basis"><option value="total">total / row</option><option value="perPiece">per piece</option><option value="perPallet">per pallet</option></select></label>
    <label class="imp-paste-profile" hidden>Paste profile <select class="imp-paste-profile-select"></select></label>
    <button type="button" class="imp-parse">Parse paste</button>
    <button type="button" class="imp-profiles" hidden>Import profiles</button>
    <label class="imp-file">Upload Excel/CSV…<input type="file" accept=".xlsx,.csv,.tsv,.txt,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" hidden></label>
    <label class="imp-file-ai" title="Upload an Excel/CSV file and let ChatGPT interpret it — handles messy rows, e.g. several pallet sizes on one line">Excel/CSV → AI…<input type="file" accept=".xlsx,.csv,.tsv,.txt,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" hidden></label>
    <button type="button" class="imp-template" title="Download a blank Excel template — a Cargo sheet to fill in, and a How to use sheet explaining every column">Excel template</button>
    <button type="button" class="imp-template-csv" title="The same blank template as a CSV — the header row only">CSV</button>
    <button type="button" class="imp-copy-prompt" title="Copy a ready-made prompt. Paste it into any AI chatbot with your packing list, then paste the reply back here — no API key needed">Copy AI prompt</button>
    <button type="button" class="imp-ai" title="Interpret the pasted text with ChatGPT — set your OpenAI key in ⚙ Settings">Parse with AI</button>
  </div>
  <p class="imp-route">No API key? Use any AI chatbot: <b>Copy AI prompt</b>, paste it into the chatbot with your packing list, then paste its reply here and click <b>Parse paste</b>.</p>
  <label class="imp-aihint" hidden><span class="imp-aihint-lbl" title="Sent to the model alongside your text, as extra context. It resolves ambiguity — it never changes what the AI is asked to produce.">Note for the AI</span>
    <input type="text" class="imp-aihint-text" spellcheck="false"
      placeholder="e.g. the third column is pallets, not pieces · sizes are in inches"></label>
  <textarea class="imp-text" rows="3" placeholder="Paste a packing-list table. For freeform text, use Parse with AI."></textarea>
  <div class="imp-review"></div>`;

// Fields a CSV column can be assigned to in the manual re-map strip (value → label). '' = ignore.
const MAP_FIELDS = [
  ['', '(ignore)'], ['qty', 'Qty'], ['description', 'Description'],
  ['l', 'L'], ['w', 'W'], ['h', 'H'], ['dims', 'L×W×H'],
  ['weight', 'Weight'], ['group', 'Group'], ['subgroup', 'Sub-group'], ['kind', 'Type (carton/pallet)'],
];
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const LEN_UNITS = ['in', 'cm', 'mm', 'm'];   // per-row length units offered in the review
const WT_UNITS = ['lb', 'kg'];               // per-row weight units offered in the review
const unitSelect = (cls, cur, opts) => `<select class="${cls}">${opts.map((u) => `<option${u === cur ? ' selected' : ''}>${u}</option>`).join('')}</select>`;

export function mountImportPanel(root) {
  root.innerHTML = TEMPLATE;
  const q = (s) => root.querySelector(s);

  // "Note for the AI": free-text context the operator can give the model before it reads a paste —
  // the standing answer to "it keeps misreading this one column". Only exists when there's a key to
  // send it with, since without one every AI path is unavailable anyway and the field would just be
  // a box that does nothing. Kept between pastes (a shop's quirk is usually the same every time) and
  // always visible on screen, so what gets sent is never hidden state.
  const HINT_STORE = 'loadnado.ai.hint';
  const hintBox = q('.imp-aihint'), hintText = q('.imp-aihint-text');
  try { hintText.value = localStorage.getItem(HINT_STORE) || ''; } catch {}
  hintText.addEventListener('change', () => { try { localStorage.setItem(HINT_STORE, hintText.value); } catch {} });
  const syncHint = () => { hintBox.hidden = !getKey(); };
  syncHint();
  onKeyChange(syncHint);
  /** Options for every AI call: key, model, and the operator's note if they wrote one. */
  const aiOpts = () => ({ key: getKey(), model: getModel(), hint: hintText.value.trim() });
  const review = q('.imp-review');
  let lastCsvText = ''; // raw text of the most recent CSV upload, so "Parse with AI" can use it too
  const parseProfilePaste = mountIntakeProfiles(q('.imp-profiles'), {
    pasteProfile: q('.imp-paste-profile-select'),
    pastedText: () => q('.imp-text').value,
    openReview: ({ rows, issues }, profile) => {
      lastCsvText = '';
      const warnings = issues.filter((issue) => issue.severity === 'warning').length;
      const name = esc(profile.name || 'Unsaved import profile');
      renderReview(rows, profile, name + ' — review quantities, units, and weights before adding cargo.' +
        (warnings ? ' ' + warnings + ' source warnings were noted in the profile preview.' : ''), { custom: true });
    },
    closeReview: () => {
      if (review.dataset.custom === 'true') {
        review.replaceChildren();
        delete review.dataset.custom;
      }
    },
  });
  const drafts = new Map();
  let draftTab = activePlanTab();
  subscribe((event) => {
    if (event.type !== 'state:load') return;
    const nextTab = activePlanTab();
    const tabAction = event.tabSwitch || event.tabEdit;
    if (tabAction && nextTab === draftTab) return;
    if (tabAction) {
      drafts.set(draftTab, { text: q('.imp-text').value, csv: lastCsvText, custom: review.dataset.custom,
        children: [...review.childNodes].filter((node) => !node.classList?.contains('imp-ai-working')) });
    } else {
      drafts.clear();
      if (!event.tabbed) return;
    }
    draftTab = nextTab;
    const draft = drafts.get(nextTab);
    q('.imp-text').value = draft?.text || '';
    lastCsvText = draft?.csv || '';
    review.replaceChildren(...(draft?.children || []));
    if (draft?.custom) review.dataset.custom = draft.custom;
    else delete review.dataset.custom;
  });
  // The review table is far wider than the panel, so a note spanning the table would run off-screen.
  // Publish the VISIBLE width for the exclusion note to pin itself to — kept live, because the
  // importer can be expanded into a large window and back.
  if (review && typeof ResizeObserver !== 'undefined') {
    new ResizeObserver(() => review.style.setProperty('--rev-vw', review.clientWidth + 'px')).observe(review);
  }

  // Recompute the "base carries X" note for a review row from its layers + weight + unit (the load the
  // bottom piece bears at the chosen stack height — so weight is visible at the decision point).
  function updateStackBase(tr) {
    const el = tr.querySelector('.imp-stack-base'); if (!el) return;
    const layers = parseInt(tr.querySelector('.imp-stack')?.value, 10);
    const wt = parseFloat(tr.querySelector('.rf[data-f="weight"]')?.value);
    const wu = tr.querySelector('.imp-uom-wt')?.value || '';
    if (!Number.isFinite(layers) || layers < 1) { el.textContent = ''; return; }
    if (layers === 1) { el.textContent = 'no stack'; return; }
    if (!Number.isFinite(wt) || wt <= 0) { el.textContent = ''; return; }
    el.textContent = `base: ${Math.round((layers - 1) * wt).toLocaleString('en-US')} ${wu}`;
  }
  review.addEventListener('input', (e) => { const tr = e.target.closest?.('.rev-row'); if (tr && e.target.matches('.imp-stack, .rf[data-f="weight"]')) updateStackBase(tr); });
  review.addEventListener('change', (e) => { const tr = e.target.closest?.('.rev-row'); if (tr && e.target.matches('.imp-uom-wt')) updateStackBase(tr); });

  // Animated "AI is working" stepper — cycles reassuring status lines during the (non-streaming) call
  // so the user can see the model is chewing through the manifest. Returns a stop() to clear it.
  function aiStepper(setText, what) {
    const steps = [`Contacting ${getModel()}…`, `Reading ${what}…`, 'Structuring the rows…', 'Almost there…'];
    setText(steps[0]);
    let i = 0;
    const t = setInterval(() => { i = Math.min(i + 1, steps.length - 1); setText(steps[i]); }, 1200);
    return () => clearInterval(t);
  }

  // A pasted table takes the same mapping and review path as an uploaded spreadsheet.
  q('.imp-parse').addEventListener('click', () => {
    const tableText = extractFencedBlock(q('.imp-text').value);
    try { if (parseProfilePaste(tableText)) return; }
    catch (error) {
      delete review.dataset.custom;
      review.innerHTML = '<p class="imp-msg err">' + esc(error.message) + '</p>';
      return;
    }
    const shape = tableShape(tableText);
    if (shape) {
      const map = detectMapping(shape.header);
      if (looksLikeCargoTable(map)) {
        lastCsvText = tableText;
        renderCsvReview(shape.header, shape.dataRows, map, basisProfile('perPiece'));
        return;
      }
    }
    review.innerHTML = '<p class="imp-msg">Paste a packing-list table with column headers, upload Excel/CSV, or use Parse with AI for freeform text.</p>';
  });

  // Excel (.xlsx) / CSV / TSV upload → rows[][] → auto-map columns → same review-before-commit table.
  q('.imp-file input').addEventListener('change', async (e) => {
    const file = e.target.files[0]; if (!file) return;
    const revision = planViewRevision();
    let rows = [], text = '';
    try {
      if (isXlsxFile(file)) { rows = await readXlsx(await file.arrayBuffer()); text = rowsToTsv(rows); }
      else { text = await file.text(); rows = parseDelimited(text); }
    } catch (err) { if (revision !== planViewRevision()) return; review.innerHTML = `<p class="imp-msg err">Read error: ${esc(err.message)}</p>`; return; }
    e.target.value = '';
    if (revision !== planViewRevision()) return;
    lastCsvText = text; // remember it (TSV for xlsx) so "Parse with AI" can send this same sheet
    if (rows.length < 2) { review.innerHTML = '<p class="imp-msg">Need a header row plus at least one data row.</p>'; return; }
    const header = rows[0], map = detectMapping(header);
    q('.imp-basis').value = 'perPiece'; // spreadsheet weights are per-piece by convention
    const profile = { dimUnit: q('.imp-dim').value, weightUnit: q('.imp-wt').value, weightBasis: 'perPiece' };
    renderCsvReview(header, rows.slice(1), map, profile);
  });

  // Shared AI path — used by the "Parse with AI" button (textarea) AND the "CSV → AI" upload. The AI
  // is good at messy input the column-mapper can't handle, e.g. several pallet sizes on one CSV line
  // (it returns one row per size). Returns canonical in / lb / per-piece, so pin the importer to that.
  // The OpenAI key/model are set in the ⚙ Settings panel and read live via getKey()/getModel().
  // Does `text` look like a DELIMITED TABLE (header + multi-column data rows)? Distinguishes a real
  // packing-list sheet from freeform prose. Cheap structural test.
  function tableShape(text) {
    let rows;
    try { rows = parseDelimited(text); } catch { return null; }
    if (rows.length < 2) return null;
    const header = rows[0];
    if (header.length < 2) return null; // one column ⇒ not a table (freeform lines)
    const dataRows = rows.slice(1);
    const multi = dataRows.filter((r) => r.length >= 2).length;
    if (multi < Math.ceil(dataRows.length / 2)) return null; // most rows must be multi-column
    return { header, dataRows };
  }

  const basisProfile = (basis = 'perPiece') => {
    q('.imp-basis').value = basis;
    return { dimUnit: q('.imp-dim').value, weightUnit: q('.imp-wt').value, weightBasis: basis };
  };
  // afterbegin ⇒ the new node is always the FIRST match for its class, so the return value is safe to
  // use immediately (e.g. to append a follow-up button onto the banner just inserted).
  const impBanner = (html, cls = 'imp-auto') => {
    review.insertAdjacentHTML('afterbegin', `<p class="imp-msg ${cls}">${html}</p>`);
    return review.querySelector(`.imp-msg.${cls}`);
  };

  // Full row-by-row extraction by the model — the expensive, unconditional path. Used for genuinely
  // freeform text, AND as an explicit opt-in escalation the user can request on a table when the
  // structure mapping (Tier 2) isn't enough (e.g. one row secretly lists several distinct sizes).
  async function runFullExtraction(text, sourceLabel) {
    const revision = planViewRevision();
    if (!getKey()) { review.innerHTML = '<p class="imp-msg err">Add your OpenAI API key in ⚙ Settings first.</p>'; return; }
    const btn = q('.imp-ai');
    review.innerHTML = `<div class="imp-ai-working"><span class="imp-ai-spin"></span><span class="imp-ai-step"></span></div>`;
    const stepEl = review.querySelector('.imp-ai-step');
    const stop = aiStepper((t) => { if (stepEl) stepEl.textContent = t; }, `read every row of ${sourceLabel}`);
    btn.disabled = true;
    let items;
    try {
      items = await parseWithAI(text, aiOpts());
    } catch (e) {
      stop();
      btn.disabled = false;
      if (revision !== planViewRevision()) return;
      review.innerHTML = `<p class="imp-msg err">${esc(e.message)}</p>`;
      btn.disabled = false;
      return;
    }
    stop();
    btn.disabled = false;
    if (revision !== planViewRevision()) return;
    const rows = itemsToReviewRows(items);
    // The AI reduced row-totals to per-piece already; per-row unit dropdowns carry each row's own
    // source units (e.g. kg / cm), and the commit step converts to canonical inch/lb.
    q('.imp-basis').value = 'perPiece';
    const profile = { dimUnit: q('.imp-dim').value, weightUnit: q('.imp-wt').value, weightBasis: 'perPiece' };
    renderReview(rows, profile, `AI read every row of ${sourceLabel} — per piece, in the units it detected. Check the weights & units before committing.`);
  }

  // "Parse with AI" / "Excel/CSV → AI…" resolve in tiers. The model is NEVER asked to read every row
  // BY DEFAULT (small models miscount long repetitive sheets and it's costly). Instead:
  //   1. Structured table the built-in mapper recognises → deterministic parse. Exact, free, no tokens.
  //      Skipped when forceAI is set — an explicit "AI" entry point must always actually reach the
  //      model, never silently fall back to the free path the user didn't ask for.
  //   2. A table the mapper can't fully read, OR forceAI on a table it CAN read → the model reads the
  //      STRUCTURE only (header + a few sample rows) and Loadnado extracts every row from that mapping.
  //      Exact counts, tiny token cost. Every table rendered this way (or via Tier 1) also offers a
  //      "Map with AI instead" button (see renderCsvReview) so this is never a dead end, and a
  //      successful Tier-2 map offers "Read every row with AI instead" for genuinely messy rows.
  //   3. Genuinely freeform text (no table shape), or an explicit fullRead request → full row
  //      extraction by the model (runFullExtraction).
  async function runAI(text, sourceLabel, { forceAI = false, fullRead = false } = {}) {
    const revision = planViewRevision();
    if (!text || !text.trim()) { review.innerHTML = '<p class="imp-msg">Nothing to send — paste text or pick a CSV first.</p>'; return; }
    if (fullRead) return runFullExtraction(text, sourceLabel);
    const btn = q('.imp-ai');
    const shape = tableShape(text);
    if (shape) {
      const detMap = detectMapping(shape.header);
      const hasDims = (detMap.l != null && detMap.w != null && detMap.h != null) || detMap.dims != null;
      const detHasCore = detMap.description != null && detMap.qty != null && hasDims;
      // Tier 1 — mapper already recognises the columns: deterministic, no AI.
      if (detHasCore && !forceAI) {
        renderCsvReview(shape.header, shape.dataRows, detMap, basisProfile());
        impBanner("Structured table detected — parsed exactly by the column mapper (no AI, no tokens used). Adjust the column mapping below, or ask AI to double-check it.");
        return;
      }
      // Tier 2 — AI reads the STRUCTURE, Loadnado extracts the rows.
      if (getKey()) {
        review.innerHTML = `<div class="imp-ai-working"><span class="imp-ai-spin"></span><span class="imp-ai-step"></span></div>`;
        const stepEl = review.querySelector('.imp-ai-step');
        const stop = aiStepper((t) => { if (stepEl) stepEl.textContent = t; }, `map the columns of ${sourceLabel}`);
        btn.disabled = true;
        try {
          const { map, weightBasis } = await mapTableWithAI(shape.header, shape.dataRows, aiOpts());
          stop(); btn.disabled = false;
          if (revision !== planViewRevision()) return;
          renderCsvReview(shape.header, shape.dataRows, map, basisProfile(weightBasis));
          // Exact — the parser counts, not the model. Cargo rows only: a total row is now kept on screen
          // (excluded, with its arithmetic) and must not inflate this number.
          const n = flagExclusions(toReviewRows(shape.dataRows, map)).filter((r) => !r.excluded).length;
          const banner = impBanner(`AI mapped the columns — Loadnado extracted <b>${n}</b> row(s) exactly (the model reads the layout, never counts every row — cheap). Adjust the mapping below if needed.`);
          const fullBtn = document.createElement('button');
          fullBtn.type = 'button'; fullBtn.className = 'imp-ai-fullread';
          fullBtn.textContent = 'Read every row with AI instead';
          fullBtn.title = 'Slower and costs more tokens — use when individual rows are messy (e.g. one row lists several distinct sizes)';
          fullBtn.addEventListener('click', () => runAI(text, sourceLabel, { fullRead: true }));
          banner.append(' ', fullBtn);
        } catch (e) {
          stop(); btn.disabled = false;
          if (revision !== planViewRevision()) return;
          renderCsvReview(shape.header, shape.dataRows, detMap, basisProfile()); // partial map to finish by hand
          impBanner(`Couldn't auto-map the columns (${esc(e.message)}). Map them by hand below.`, 'err');
        }
        return;
      }
      // Tabular but no key → deterministic partial map + manual remap strip (renderCsvReview shows
      // the "add a key" hint itself).
      renderCsvReview(shape.header, shape.dataRows, detMap, basisProfile());
      impBanner('Table detected — set the column mapping below.');
      return;
    }
    // Not table-shaped: full row extraction by the model.
    return runFullExtraction(text, sourceLabel);
  }

  // "Parse with AI" sends the pasted text — or, if that's empty, the most recently uploaded CSV — so
  // you can upload a CSV and then just hit this button (no need to find the separate "CSV → AI…").
  // forceAI: true — this is an explicit AI request, it must always actually reach the model.
  q('.imp-ai').addEventListener('click', () => {
    const pasted = q('.imp-text').value.trim();
    if (pasted) runAI(pasted, 'the pasted text', { forceAI: true });
    else if (lastCsvText.trim()) runAI(lastCsvText, 'the uploaded CSV', { forceAI: true });
    else review.innerHTML = '<p class="imp-msg">Nothing to send — paste text, or upload a CSV first (then click Parse with AI).</p>';
  });

  // Excel/CSV → AI: read the file to text (xlsx → TSV) and hand it to ChatGPT. forceAI: true — the
  // button promises AI interpretation, so it must never silently take the free deterministic path.
  // The raw text stays in lastCsvText (persists in the intake until commit/clear), so "Map with AI" /
  // "Read every row with AI" can always re-send this same upload later without re-picking the file.
  q('.imp-file-ai input').addEventListener('change', async (e) => {
    const file = e.target.files[0]; if (!file) return;
    const revision = planViewRevision();
    let text = '';
    try { text = isXlsxFile(file) ? rowsToTsv(await readXlsx(await file.arrayBuffer())) : await file.text(); }
    catch (err) { if (revision !== planViewRevision()) return; review.innerHTML = `<p class="imp-msg err">Read error: ${esc(err.message)}</p>`; return; }
    e.target.value = '';
    if (revision !== planViewRevision()) return;
    lastCsvText = text; // remember it too, so a later "Parse with AI" click re-sends the same sheet
    runAI(text, `“${file.name}”`, { forceAI: true });
  });

  // The template. It used to ship two example rows under a button promising a BLANK CSV, and people
  // imported them as cargo. Now the data sheet is truly blank; the example lives on the workbook's
  // separate "How to use" sheet (never imported — the reader takes the first sheet only) and in the
  // copied AI prompt. See core/intake-template.js.
  const download = (bytes, type, name) => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([bytes], { type }));
    a.download = name; a.click(); URL.revokeObjectURL(a.href);
  };
  q('.imp-template').addEventListener('click', () => download(buildXlsx(templateWorkbook()),
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'loadnado-cargo-template.xlsx'));
  q('.imp-template-csv').addEventListener('click', () => download(templateCsv(), 'text/csv', 'loadnado-cargo-template.csv'));

  // AI intake with NO API key: the operator pastes this prompt plus their packing list into any
  // chatbot, then pastes the reply back into the paste box — "Parse paste" reads it as a table.
  q('.imp-copy-prompt').addEventListener('click', async () => {
    const btn = q('.imp-copy-prompt'), text = aiPrompt();
    let ok = false;
    try { await navigator.clipboard.writeText(text); ok = true; } catch { /* fall through */ }
    if (!ok) { // older WebViews / a non-secure origin: the textarea + execCommand route
      const ta = Object.assign(document.createElement('textarea'), { value: text });
      ta.style.cssText = 'position:fixed;opacity:0'; document.body.appendChild(ta); ta.select();
      try { ok = document.execCommand('copy'); } catch { ok = false; }
      ta.remove();
    }
    if (ok) {
      const was = btn.textContent; btn.textContent = 'Copied ✓';
      setTimeout(() => { btn.textContent = was; }, 1800);
      return;
    }
    // Couldn't reach the clipboard at all — hand the prompt over to copy by hand rather than fail silently.
    review.innerHTML = '<p class="imp-msg">Couldn\u2019t copy automatically — select all of this and copy it:</p>'
      + `<textarea class="imp-prompt-manual" rows="10" readonly>${esc(text)}</textarea>`;
    review.querySelector('.imp-prompt-manual')?.select();
  });

  // Expand: pop the whole importer into a near-fullscreen window when the review gets crowded. We
  // PORTAL the live #import node into a modal (and back), so all state + listeners are preserved.
  let placeholder = null, modal = null, expandEl = null;
  const expandBtn = q('.imp-expand');
  const onModalKey = (e) => { if (e.key === 'Escape' && modal) collapseImporter(); };
  // Expand the WHOLE intake stack (manual entry + importer) when present, so the detailed fields are in
  // the enlarged window too; fall back to just #import if it's mounted standalone.
  function expandImporter() {
    if (modal) return;
    expandEl = root.closest('.wk-ov-stack') || root;
    placeholder = document.createComment('intake-slot');
    expandEl.parentNode.insertBefore(placeholder, expandEl);
    modal = document.createElement('div'); modal.className = 'imp-modal-back';
    const card = document.createElement('div'); card.className = 'imp-modal-card';
    modal.appendChild(card); card.appendChild(expandEl); // move the intake stack into the modal
    document.body.appendChild(modal);
    modal.addEventListener('mousedown', (e) => { if (e.target === modal) collapseImporter(); });
    window.addEventListener('keydown', onModalKey);
    expandBtn.textContent = '⤡ Close window'; expandBtn.title = 'Return intake to the sidebar (Esc)';
    root.classList.add('imp-expanded');
  }
  function collapseImporter() {
    if (!modal) return;
    placeholder.parentNode.insertBefore(expandEl, placeholder); placeholder.remove(); placeholder = null;
    modal.remove(); modal = null; expandEl = null;
    window.removeEventListener('keydown', onModalKey);
    expandBtn.textContent = '⤢ Expand'; expandBtn.title = 'Open intake in a large window';
    root.classList.remove('imp-expanded');
  }
  expandBtn.addEventListener('click', () => (modal ? collapseImporter() : expandImporter()));

  // CSV review = a manual column→field re-map strip on top of the normal review table. Column ORDER
  // never matters (mapping is by assignment, not position); this also lets you fix a column whose
  // header wasn't auto-recognized. Changing any dropdown re-derives the rows and re-renders.
  function renderCsvReview(header, dataRows, map, profile) {
    const sample = dataRows[0] || [];
    const fieldFor = (col) => Object.keys(map).find((f) => map[f] === col) || '';
    const cols = header.map((h, i) => {
      const opts = MAP_FIELDS.map(([v, l]) => `<option value="${v}"${v === fieldFor(i) ? ' selected' : ''}>${l}</option>`).join('');
      return `<label class="imp-map-col"><span class="imp-map-name">${esc(h) || 'col ' + (i + 1)}</span>`
        + `<select class="imp-map-sel" data-col="${i}">${opts}</select>`
        + `<span class="imp-map-eg">${esc((sample[i] ?? '').toString().slice(0, 20))}</span></label>`;
    }).join('');
    renderReview(toReviewRows(dataRows, map), profile, mappingNote(header, map));
    review.insertAdjacentHTML('afterbegin',
      `<div class="imp-map-edit"><span class="imp-map-h">Columns → fields — change any the importer got wrong (order doesn't matter):</span>`
      + `<div class="imp-map-cols">${cols}</div></div>`);
    // AI assist offer — shown on EVERY deterministically-mapped table (however it got here: the plain
    // upload, a Tier-1 auto-map, or a partial map), so "the mapper handled it" is never a dead end —
    // the model can double-check or redo the mapping on demand. Reuses lastCsvText, which persists in
    // the intake through any number of remaps/AI calls until the rows are actually committed or cleared.
    const aiRow = document.createElement('div'); aiRow.className = 'imp-ai-row';
    if (getKey()) {
      aiRow.innerHTML = `<button type="button" class="imp-ai-offer" title="Send the header + a few sample rows to ${esc(getModel())} to double-check (or fix) this mapping">🤖 Map with AI instead</button>`;
      aiRow.querySelector('.imp-ai-offer').addEventListener('click', () => runAI(lastCsvText, 'the uploaded file', { forceAI: true }));
    } else {
      aiRow.innerHTML = `<span class="imp-ai-offer-hint">Add an OpenAI key in ⚙ Settings to let AI double-check this mapping.</span>`;
    }
    review.insertBefore(aiRow, review.firstChild); // real node, not a re-parsed HTML string — keeps the listener
    review.querySelectorAll('.imp-map-sel').forEach((sel) => sel.addEventListener('change', () => {
      const next = {}; // rebuild from every dropdown; a field belongs to at most one column (last wins)
      review.querySelectorAll('.imp-map-sel').forEach((s) => { if (s.value) next[s.value] = Number(s.dataset.col); });
      // Re-read the units off the NEWLY pointed-at headers. Rebuilding the map from the dropdowns
      // alone dropped __dimUnit/__weightUnit, so hand-mapping a column called "LWH - inches" to
      // L×W×H produced rows in the panel's default unit instead of inches — a 49" pallet silently
      // became a 49 cm one, with the right number on screen the whole time.
      Object.assign(next, unitsFromHeader(header, next));
      renderCsvReview(header, dataRows, next, profile);
    }));
  }

  function renderReview(rows, profile, note = '', { custom = false } = {}) {
    review.dataset.custom = String(custom);
    // Profile tables were already classified in preview; manifest patterns explicitly mark cargo.
    if (!custom) rows = flagExclusions(rows);
    const included = () => rows.filter((r) => !r.excluded).length;
    const basisLabel = profile.weightBasis === 'total' ? 'total' : profile.weightBasis === 'perPallet' ? 'per pallet' : 'per piece';
    const prof = state.groupingProfile;
    // Defaults for rows that don't carry a unit (and for the "apply to all" pickers): the panel's
    // dropdowns. Each row preselects its own most-correct unit (parser-stamped: air=cm/kg, AI=in/lb,
    // CSV=whatever its unit column said) — falling back to these defaults.
    // Prefer what the ROWS say over the panel's dropdowns: a CSV whose header named its units, or a
    // custom format that declares its own, has already answered this question, and the "set units for
    // all rows" picker showing something different is how a wrong unit gets applied by accident.
    const onlyUnit = (key, allowed) => {
      const seen = new Set(rows.map((r) => r[key]).filter((u) => allowed.includes(u)));
      return seen.size === 1 ? [...seen][0] : null;
    };
    const defLen = (custom ? profile.dimUnit : onlyUnit('dimUnit', LEN_UNITS)) || (LEN_UNITS.includes(q('.imp-dim').value) ? q('.imp-dim').value : 'in');
    const defWt = (custom ? profile.weightUnit : onlyUnit('weightUnit', WT_UNITS)) || (WT_UNITS.includes(q('.imp-wt').value) ? q('.imp-wt').value : 'lb');
    const body = rows.map((r, i) => {
      const rl = LEN_UNITS.includes(r.dimUnit) ? r.dimUnit : defLen;
      const rw = WT_UNITS.includes(r.weightUnit) ? r.weightUnit : defWt;
      return `
      <tr class="rev-row${r.excluded ? ' rev-excluded' : ''}" data-i="${i}">
        <td class="rev-cb"><span class="rc-cb"></span></td>
        <td><input class="rf" data-f="qty" type="number" min="1" value="${r.qty}"></td>
        <td><input class="rf" data-f="description" value="${esc(r.description)}" placeholder="(describe)"></td>
        <td><input class="rf grp" data-f="tier1" value="${esc(r.provenance?.consolidationRef)}" placeholder="${esc(prof.tier1Label)}"></td>
        <td><input class="rf grp" data-f="tier2" value="${esc(r.provenance?.consignmentRef)}" placeholder="${esc(prof.tier2Label)}"></td>
        <td class="rev-kind"><div class="imp-kind-pill">
          <button type="button" class="bx-pill${r.kind === 'carton' ? '' : ' active'}" data-kind="other">Crate/pallet</button>
          <button type="button" class="bx-pill${r.kind === 'carton' ? ' active' : ''}" data-kind="carton">Carton</button>
        </div></td>
        <td><input class="rf dim" data-f="l" type="number" step="any" value="${r.l}"></td>
        <td><input class="rf dim" data-f="w" type="number" step="any" value="${r.w}"></td>
        <td><input class="rf dim" data-f="h" type="number" step="any" value="${r.h}"></td>
        <td>${unitSelect('imp-uom-len', rl, LEN_UNITS)}</td>
        <td><input class="rf wt" data-f="weight" type="number" step="any" value="${r.weight ?? ''}" placeholder="(enter)"></td>
        <td>${unitSelect('imp-uom-wt', rw, WT_UNITS)}</td>
        <td class="rev-stack">
          <input class="rf imp-stack" data-f="stack" type="number" min="1" step="1" value="${r.maxStackLayers ?? ''}" placeholder="∞" title="Max layers TOTAL incl. base — 1 = no stacking, blank = no limit">
          <span class="imp-stack-base"></span>
          ${r.stackConflict ? `<span class="imp-stack-flag" title="Conflicting stack rating in the source: ${esc(String(r.stackConflict.primary))} vs ${esc(String(r.stackConflict.alt))}${r.stackConflict.note ? ' — “' + esc(r.stackConflict.note) + '”' : ''}. Defaulted to the lower (${esc(String(r.stackConflict.primary))}). A 2-vs-3 gap is usually ‘total layers’ vs ‘layers on top’ — confirm with the shipper, don’t resolve by rule.">⚠ ${esc(String(r.stackConflict.primary))}/${esc(String(r.stackConflict.alt))}</span><label class="imp-stack-ackwrap" title="Acknowledge the conflicting stack rating before committing"><input type="checkbox" class="imp-stack-ack"> ok</label>` : ''}
        </td>
        <td class="rev-warn">${esc([r.sourceLoc, ...(r.warnings || [])].filter(Boolean).join(' · '))}${custom ? '<br><button type="button" class="ip-skip-row" aria-pressed="false">Skip row</button>' : ''}${custom && r.warnings.some((warning) => /unit|unrecognized/.test(warning)) ? '<br><label><input type="checkbox" class="ip-ack-values"> Confirm units/type</label>' : ''}</td>
      </tr>${r.excluded ? `
      <tr class="rev-excl-note" data-for="${i}"><td colspan="14"><div class="rev-excl-in"><button type="button" class="rev-include" title="Import this row after all">Include</button><span class="rev-excl-why">Not imported — ${esc(r.excluded.reason)}.</span></div></td></tr>`
      // A row KEPT but questioned (a total that doesn't add up): imported as it stands, said out loud.
      : r.flag ? `
      <tr class="rev-flag-note" data-for="${i}"><td colspan="14"><div class="rev-excl-in"><span class="rev-flag-why">⚠ ${esc(r.flag.reason)}.</span></div></td></tr>` : ''}`;
    }).join('');
    review.innerHTML = `
      ${note ? `<p class="imp-msg imp-map">${note}</p>` : ''}
      <div class="imp-uom-all">Set units for all rows —
        Dims ${unitSelect('imp-uom-all-len', defLen, LEN_UNITS)}
        Weight ${unitSelect('imp-uom-all-wt', defWt, WT_UNITS)}
        <button type="button" class="imp-uom-apply">Apply to all</button></div>
      <div class="imp-bulk-bar">
        <span class="imp-bulk-lbl">Bulk-edit rows —</span>
        <select class="imp-bulk-field">
          <optgroup label="Common">
            <option value="kind">Cargo type</option>
            <option value="tier2">${esc(prof.tier2Label)}</option>
            <option value="tier1">${esc(prof.tier1Label)}</option>
            <option value="stack">Stack layers</option>
          </optgroup>
          <optgroup label="Advanced — overwrites entered data">
            <option value="description">Description</option>
            <option value="qty">Qty</option>
            <option value="l">L</option>
            <option value="w">W</option>
            <option value="h">H</option>
            <option value="weight">Weight</option>
          </optgroup>
        </select>
        <span class="imp-bulk-val"></span>
        <div class="rc-scope imp-bulk-scope">
          <button type="button" class="rc-seg on" data-scope="all">All rows (${rows.length})</button>
          <button type="button" class="rc-seg" data-scope="selected">Selected (0)</button>
        </div>
        <button type="button" class="imp-bulk-apply">Apply</button>
        <span class="imp-bulk-hint">Click a row to select it (or drag over several) when using “Selected”.</span>
      </div>
      <table class="imp-table">
        <thead><tr><th class="rev-cb-h"></th><th>Qty</th><th>Description</th><th>${esc(prof.tier1Label)}</th><th>${esc(prof.tier2Label)}</th><th>Type</th><th>L</th><th>W</th><th>H</th><th>Dim&nbsp;unit</th><th>Wt (${basisLabel})</th><th>Wt&nbsp;unit</th><th title="Max stack layers, total incl. base — 1 = no stacking, blank = no limit. Shows the load the bottom piece carries.">Stack</th><th>Warnings</th></tr></thead>
        <tbody>${body}</tbody>
      </table>
      ${custom ? '' : `<div class="imp-nl"><input type="text" class="imp-nl-text" placeholder="Edit with AI — e.g. “delete rows with no weight”, “set Group to ACME”, “make weights per pallet”"><button type="button" class="imp-nl-apply" title="Send these rows + your instruction to ChatGPT and apply its edits (key in ⚙ Settings)">Apply edit</button><span class="imp-nl-msg"></span></div>`}
      <div class="imp-commit"><button type="button" class="imp-commit-btn">Commit ${included()} row(s)</button>${rows.some((r) => r.stackConflict) ? `<button type="button" class="imp-ack-all" title="Tick “ok” on every row with a conflicting stack rating">OK all stack conflicts</button>` : ''}<label class="imp-standby-opt" title="Commit these pieces straight into standby instead of staging"><input type="checkbox" class="imp-standby-chk"> Add all to standby</label><button type="button" class="imp-clear" title="Discard all parsed rows and start over">Clear rows</button><span class="imp-msg"></span></div>`;
    review.querySelector('.imp-commit-btn').addEventListener('click', () => commitReview(rows, profile, { custom }));
    for (const button of review.querySelectorAll('.ip-skip-row')) {
      button.addEventListener('click', (event) => {
        event.stopPropagation();
        const tr = button.closest('.rev-row');
        if (tr.classList.contains('rev-excluded') && button.getAttribute('aria-pressed') === 'false') return;
        const skip = tr.classList.toggle('rev-excluded');
        button.textContent = skip ? 'Restore row' : 'Skip row';
        button.setAttribute('aria-pressed', skip);
        const counted = review.querySelectorAll('.rev-row:not(.rev-excluded)').length;
        review.querySelector('.imp-commit-btn').textContent = 'Commit ' + counted + ' row(s)';
      });
    }
    // Include an excluded row after all — the exclusion is a judgement, and the operator overrules it here.
    // The reason sits in its own row directly UNDER the struck-through one, starting at the left edge:
    // the review is far wider than the panel, and in the last column it was off-screen, which left a
    // struck-through row with no visible why — and, wrapped one word per line, five times too tall.
    review.querySelectorAll('.rev-include').forEach((b) => b.addEventListener('click', (e) => {
      e.stopPropagation(); // a row click selects it for bulk edit; this click is not that
      const note = b.closest('.rev-excl-note'), i = Number(note.dataset.for);
      if (rows[i]) rows[i] = { ...rows[i], excluded: null };
      review.querySelector(`.rev-row[data-i="${i}"]`)?.classList.remove('rev-excluded');
      note.remove();
      review.querySelector('.imp-commit-btn').textContent = `Commit ${included()} row(s)`;
    }));
    review.querySelector('.imp-ack-all')?.addEventListener('click', () => {
      review.querySelectorAll('.imp-stack-ack').forEach((cb) => { cb.checked = true; });
      const m = review.querySelector('.imp-commit .imp-msg'); if (m) m.textContent = '';
    });
    review.querySelector('.imp-clear')?.addEventListener('click', () => { review.innerHTML = ''; lastCsvText = ''; });
    review.querySelector('.imp-uom-apply').addEventListener('click', () => {
      const len = review.querySelector('.imp-uom-all-len').value, wt = review.querySelector('.imp-uom-all-wt').value;
      review.querySelectorAll('.imp-uom-len').forEach((s) => { s.value = len; });
      review.querySelectorAll('.imp-uom-wt').forEach((s) => { s.value = wt; });
    });
    // Natural-language edit of the current (possibly hand-tweaked) rows via ChatGPT.
    const nlBtn = review.querySelector('.imp-nl-apply'), nlText = review.querySelector('.imp-nl-text'), nlMsg = review.querySelector('.imp-nl-msg');
    if (nlBtn) {
      const run = () => applyNlEdit(nlText.value, nlMsg, nlBtn);
      nlBtn.addEventListener('click', run);
      nlText.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); run(); } });
    }
    review.querySelectorAll('.rev-row').forEach(updateStackBase); // seed the bottom-piece load notes
    wireKindPills();
    wireBulkBar(rows.length, defLen, defWt);
  }

  // Per-row Cargo type pill (Crate/pallet ↔ Carton) — same 2-state toggle entry-form.js uses, just
  // scoped to one row here. Delegated on `review` so it survives every renderReview() re-render.
  function wireKindPills() {
    review.querySelectorAll('.imp-kind-pill').forEach((wrap) => {
      wrap.querySelectorAll('.bx-pill').forEach((btn) => {
        btn.addEventListener('click', () => {
          wrap.querySelectorAll('.bx-pill').forEach((b) => b.classList.toggle('active', b === btn));
        });
      });
    });
  }

  // Bulk-apply toolbar: select rows (marquee drag / ctrl-click, like recolor.js's piece list — or just
  // use "All rows"), pick ONE field, set its value once, apply to every target row's live inputs. No
  // core-state changes here — rows are still just review inputs until Commit; this only edits what
  // Commit will read. "All rows" requires an explicit confirm (destructive-ish: touches every row).
  function wireBulkBar(rowCount, defLen = 'in', defWt = 'lb') {
    const bar = review.querySelector('.imp-bulk-bar'); if (!bar) return;
    const fieldSel = bar.querySelector('.imp-bulk-field');
    const valSlot = bar.querySelector('.imp-bulk-val');
    const scopeAll = bar.querySelector('[data-scope="all"]'), scopeSel = bar.querySelector('[data-scope="selected"]');
    const applyBtn = bar.querySelector('.imp-bulk-apply');
    let scope = 'all';
    const selected = new Set(); // row indices (data-i) — cleared on every re-render, same as recolor.js's per-open selection
    let dragging = false, dragAnchor = -1;
    let bulkKind = 'other'; // pill state lives outside the DOM the same way renderReview's own state does

    function renderVal() {
      const f = fieldSel.value;
      if (f === 'kind') {
        valSlot.innerHTML = `<div class="imp-kind-pill">
          <button type="button" class="bx-pill${bulkKind === 'carton' ? '' : ' active'}" data-kind="other">Crate/pallet</button>
          <button type="button" class="bx-pill${bulkKind === 'carton' ? ' active' : ''}" data-kind="carton">Carton</button>
        </div>`;
        valSlot.querySelectorAll('.bx-pill').forEach((b) => b.addEventListener('click', () => { bulkKind = b.dataset.kind; renderVal(); }));
      } else if (['description', 'tier1', 'tier2'].includes(f)) {
        valSlot.innerHTML = `<input type="text" class="imp-bulk-input">`;
      } else if (['l', 'w', 'h'].includes(f)) {
        // A bare number is meaningless without its unit. Typing 49 into a bulk L with the rows
        // sitting on cm wrote 49 cm — the number you asked for, in a unit you never chose.
        valSlot.innerHTML = `<input type="number" step="any" class="imp-bulk-input">`
          + unitSelect('imp-bulk-uom', defLen, LEN_UNITS);
      } else if (f === 'weight') {
        valSlot.innerHTML = `<input type="number" step="any" class="imp-bulk-input">`
          + unitSelect('imp-bulk-uom', defWt, WT_UNITS);
      } else {
        valSlot.innerHTML = `<input type="number" step="any" class="imp-bulk-input">`;
      }
    }
    fieldSel.addEventListener('change', renderVal);
    renderVal();

    function setScope(s) {
      scope = s;
      scopeAll.classList.toggle('on', s === 'all');
      scopeSel.classList.toggle('on', s === 'selected');
    }
    scopeAll.addEventListener('click', () => setScope('all'));
    scopeSel.addEventListener('click', () => setScope('selected'));

    function paintSelection() {
      review.querySelectorAll('.rev-row').forEach((tr) => {
        const on = selected.has(tr.dataset.i);
        tr.classList.toggle('rev-sel', on);
        const cb = tr.querySelector('.rev-cb .rc-cb'); if (cb) cb.textContent = on ? '✓' : '';
      });
      scopeSel.textContent = `Selected (${selected.size})`;
    }
    const trs = [...review.querySelectorAll('.rev-row')];
    trs.forEach((tr, i) => {
      tr.addEventListener('mousedown', (e) => {
        if (e.target.closest('.rf, select, button, .bx-pill, .imp-stack-ackwrap')) return; // don't steal normal editing clicks
        setScope('selected');
        if (e.ctrlKey || e.metaKey) { selected.has(tr.dataset.i) ? selected.delete(tr.dataset.i) : selected.add(tr.dataset.i); dragging = false; }
        else { dragging = true; dragAnchor = i; selected.clear(); selected.add(tr.dataset.i); }
        paintSelection();
      });
      tr.addEventListener('mouseenter', () => {
        if (!dragging) return;
        const [a, b] = [dragAnchor, i].sort((x, y) => x - y);
        selected.clear(); trs.slice(a, b + 1).forEach((t) => selected.add(t.dataset.i));
        paintSelection();
      });
    });
    document.addEventListener('mouseup', () => { dragging = false; });

    applyBtn.addEventListener('click', async () => {
      const targets = scope === 'all' ? trs : trs.filter((tr) => selected.has(tr.dataset.i));
      if (!targets.length) return;
      if (scope === 'all') {
        const ok = await confirmDialog({
          title: 'Apply to all rows?', message: `Set ${fieldSel.selectedOptions[0].textContent} on all ${targets.length} row(s)?`,
          confirmLabel: 'Apply to all',
        });
        if (!ok) return;
      }
      const f = fieldSel.value;
      if (f === 'kind') {
        for (const tr of targets) tr.querySelectorAll('.imp-kind-pill .bx-pill').forEach((b) => b.classList.toggle('active', b.dataset.kind === bulkKind));
        return;
      }
      const val = valSlot.querySelector('.imp-bulk-input')?.value ?? '';
      if (val === '') return;
      // The unit the operator picked alongside the value rides with it onto each row, so the number
      // means the same thing after the bulk edit as it did in the box.
      const uom = valSlot.querySelector('.imp-bulk-uom')?.value || null;
      const uomCls = ['l', 'w', 'h'].includes(f) ? '.imp-uom-len' : f === 'weight' ? '.imp-uom-wt' : null;
      for (const tr of targets) {
        if (f === 'stack') { const inp = tr.querySelector('.imp-stack'); if (inp) { inp.value = val; updateStackBase(tr); } continue; }
        const inp = tr.querySelector(`.rf[data-f="${f}"]`);
        if (inp) inp.value = val;
        if (uom && uomCls) { const u = tr.querySelector(uomCls); if (u) u.value = uom; }
        if (f === 'weight') updateStackBase(tr); // the "base carries X" note reads the weight
      }
    });
  }

  // Read the CURRENT review table (including any manual edits) back into the AI's extract shape, so a
  // natural-language edit operates on exactly what the user sees.
  function currentReviewRows() {
    const num = (v) => { const x = parseFloat(v); return Number.isFinite(x) ? x : ''; };
    return [...review.querySelectorAll('.rev-row')].map((tr) => {
      const f = (n) => tr.querySelector(`.rf[data-f="${n}"]`)?.value ?? '';
      return {
        qty: parseInt(f('qty'), 10) || 1,
        description: f('description'),
        l: num(f('l')), w: num(f('w')), h: num(f('h')),
        dimUnit: tr.querySelector('.imp-uom-len')?.value || 'in',
        weight: f('weight') === '' ? '' : num(f('weight')),
        weightUnit: tr.querySelector('.imp-uom-wt')?.value || 'lb',
        weightBasis: 'perPiece',
        group: f('tier2').trim(),   // sub-group / consignment (tier 2)
        master: f('tier1').trim(),  // group / consolidation (tier 1)
        kind: tr.querySelector('.imp-kind-pill .bx-pill[data-kind="carton"]')?.classList.contains('active') ? 'carton' : 'other',
      };
    });
  }

  async function applyNlEdit(instruction, msgEl, btn) {
    const revision = planViewRevision();
    if (!instruction || !instruction.trim()) { msgEl.textContent = 'Type an instruction first.'; return; }
    if (!getKey()) { msgEl.textContent = 'Add your OpenAI API key in ⚙ Settings first.'; return; }
    const rows = currentReviewRows();
    if (!rows.length) { msgEl.textContent = 'Parse some rows first.'; return; }
    btn.disabled = true;
    const stop = aiStepper((t) => { msgEl.textContent = t; }, 'your rows');
    let items;
    try { items = await editRowsWithAI(rows, instruction, aiOpts()); }
    catch (e) { stop(); msgEl.textContent = e.message; btn.disabled = false; return; }
    stop();
    btn.disabled = false;
    if (revision !== planViewRevision()) return;
    const newRows = itemsToReviewRows(items);
    const profile = { dimUnit: q('.imp-dim').value, weightUnit: q('.imp-wt').value, weightBasis: 'perPiece' };
    renderReview(newRows, profile, `Applied edit: “${instruction.trim()}” — ${newRows.length} row(s). Review before committing.`);
  }

  function commitReview(rows, profile, { custom = false } = {}) {
    // A conflicting stack rating must be visibly acknowledged before it can be committed.
    const unacked = [...review.querySelectorAll('.rev-row')].filter((tr) => (!custom || !tr.classList.contains('rev-excluded')) &&
      tr.querySelector('.imp-stack-flag') && !tr.querySelector('.imp-stack-ack')?.checked);
    if (unacked.length) {
      const m = review.querySelector('.imp-commit .imp-msg');
      if (m) m.textContent = `${unacked.length} row(s) have a conflicting stack rating — tick “ok” to confirm before committing.`;
      return;
    }
    if (custom && review.querySelector('.rev-row:not(.rev-excluded) .ip-ack-values:not(:checked)')) {
      review.querySelector('.imp-commit .imp-msg').textContent = 'Confirm the flagged units or cargo settings, or skip those rows.';
      return;
    }
    const basis = custom ? profile.weightBasis : q('.imp-basis').value;
    const toStandby = !!review.querySelector('.imp-standby-chk')?.checked;
    let pieces = 0, lastGroup = null, skipped = 0;
    const prepared = [];
    review.querySelectorAll('.rev-row').forEach((tr, i) => {
      if (tr.classList.contains('rev-excluded')) return; // shown, struck through, not imported
      const f = (name) => tr.querySelector(`.rf[data-f="${name}"]`).value;
      const dimUnit = tr.querySelector('.imp-uom-len').value;   // per-row units chosen in the dropdowns
      const weightUnit = tr.querySelector('.imp-uom-wt').value;
      const qty = custom ? Number(f('qty')) : Math.max(1, parseInt(f('qty'), 10) || 1);
      const l = parseFloat(f('l')), w = parseFloat(f('w')), h = parseFloat(f('h')), wRaw = parseFloat(f('weight'));
      if (![l, w, h, wRaw].every(n => Number.isFinite(n) && n > 0) ||
        !Number.isSafeInteger(qty) || qty <= 0 || custom && f('stack') && (!Number.isSafeInteger(+f('stack')) || +f('stack') < 1)) {
        skipped++;
        return;
      }
      const perPiece = perPieceWeight(wRaw, qty, basis);
      const tier1 = f('tier1').trim();  // Group (tier 1 / consolidation) — now editable in the review
      const tier2 = f('tier2').trim();  // Sub-group (tier 2 / consignment)

      // Stack rating: layers TOTAL incl. base (1 ⇒ non-stackable / nothing on top; blank ⇒ no limit).
      const stackVal = tr.querySelector('.imp-stack')?.value;
      const layers = (stackVal === '' || stackVal == null) ? null : Math.max(1, parseInt(stackVal, 10) || 1);
      const kind = tr.querySelector('.imp-kind-pill .bx-pill[data-kind="carton"]')?.classList.contains('active') ? 'carton' : 'other';
      const base = {
        description: f('description').trim(),
        l: toCanonLength(l, dimUnit), w: toCanonLength(w, dimUnit), h: toCanonLength(h, dimUnit),
        weight: toCanonWeight(perPiece, weightUnit),
        kind,
        bearsLoad: layers === 1 ? false : true, canBeStacked: true, maxWeightOnTop: null,
        maxStackLayers: layers,
        provenance: { ...(rows[i]?.provenance || {}), ...(tier1 && { consolidationRef: tier1 }), ...(tier2 && { consignmentRef: tier2 }), source: custom ? 'intake-profile' : 'pattern' },
      };
      if (custom && ![base.l, base.w, base.h, base.weight].every((number) => Number.isFinite(number) && number > 0)) {
        skipped++;
        return;
      }
      prepared.push({ qty, base, tier1, tier2 });
      pieces += qty;
    });
    if (custom && (skipped || !pieces || pieces > MAX_IMPORT_PIECES)) {
      review.querySelector('.imp-commit .imp-msg').textContent = skipped
        ? 'Correct or skip ' + skipped + ' row(s) with invalid quantities, dimensions, weights, or stack ratings.'
        : pieces ? 'Use at most ' + MAX_IMPORT_PIECES + ' pieces per import.' : 'Include at least one row.';
      return;
    }
    // Profiles may expand thousands of pieces. Publish the new groups and items together and keep
    // each click (including a direct-to-standby import) as one independent history checkpoint.
    if (custom) {
      lastGroup = withAction({ label: 'Import cargo', category: 'cargo', coalesce: false }, () =>
        commitIntakeBatch(prepared, { standby: toStandby, matchTier1: true }));
    } else {
      const before = toStandby ? new Set(state.items.keys()) : null;
      withAction({ label: 'Import cargo', category: 'cargo' }, () => {
        for (const { qty, base, tier1, tier2 } of prepared) {
          const group = resolveGroup(tier2 || tier1, tier1);
          if (group) lastGroup = group.id;
          commitPieces(qty, { ...base, groupId: group?.id ?? null });
        }
      });
      if (toStandby) moveToStandby([...state.items.keys()].filter((id) => !before.has(id)));
    }
    if (lastGroup) setActiveGroup(lastGroup);
    delete review.dataset.custom;
    q('.imp-text').value = '';
    lastCsvText = ''; // the uploaded file persists in the intake only through commit — this is it
    // An incomplete row was always skipped here — silently, so a row could vanish between the review
    // and the plan. Say so: it is usually a flagged total, or a line still missing its dimensions.
    const skipNote = skipped ? ` ${skipped} row${skipped === 1 ? ' was' : 's were'} skipped — no dimensions or weight to place ${skipped === 1 ? 'it' : 'them'}.` : '';
    review.innerHTML = `<p class="imp-msg ok">Added ${pieces} piece(s) to ${toStandby ? 'standby' : 'staging'}.${skipNote}</p>`;
  }
}
