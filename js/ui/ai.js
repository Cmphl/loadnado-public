// ui/ai.js — optional ChatGPT (OpenAI) assist for the importer. Turns freeform text
// ("2 pallets of pumps ~48x40x45 620 lb each, plus a 44in crate 900lb") into structured
// cargo rows that flow into the SAME review-before-commit table as paste/CSV. The user
// supplies their own OpenAI key; it lives only in this browser's localStorage and is sent
// only to api.openai.com. We never log it, never commit it, and never send it anywhere else.

import { toCanonLength, toCanonWeight } from '../core/units.js';

const KEY_STORE = 'loadnado.openai.key';
const MODEL_STORE = 'loadnado.openai.model';
// gpt-5.4-nano: cheapest GPT-5.4-class model, built for simple high-volume tasks — a good fit
// for turning manifest lines into structured rows. Users can pick a stronger model in Settings.
const DEFAULT_MODEL = 'gpt-5.4-nano';
const ENDPOINT = 'https://api.openai.com/v1/chat/completions';

export function getKey() { try { return localStorage.getItem(KEY_STORE) || ''; } catch { return ''; } }
const keySubs = new Set();
/** Notified when the API key is set or cleared, so a surface that only exists WITH a key
 *  (the AI note field in the importer) can appear and disappear without a reload. */
export function onKeyChange(fn) { keySubs.add(fn); return () => keySubs.delete(fn); }
export function setKey(v) {
  try { v ? localStorage.setItem(KEY_STORE, v) : localStorage.removeItem(KEY_STORE); } catch {}
  for (const fn of keySubs) fn(!!v);
}
export function getModel() { try { return localStorage.getItem(MODEL_STORE) || DEFAULT_MODEL; } catch { return DEFAULT_MODEL; } }
export function setModel(v) { try { localStorage.setItem(MODEL_STORE, v || DEFAULT_MODEL); } catch {} }

/** Render the OpenAI key + model config (for the Settings menu). The key persists in this browser
 *  only; the importer's "Parse with AI" / "CSV → AI" read it live via getKey()/getModel(). */
export function mountAiSettings(root) {
  root.innerHTML = `
    <h4 class="set-sub">AI import (OpenAI)</h4>
    <div class="ai-set-row">
      <input type="password" class="ai-set-key" placeholder="OpenAI API key (sk-…)" autocomplete="off" spellcheck="false">
      <select class="ai-set-model">
        <optgroup label="GPT-5.4 / 5.6 (newest)">
          <option value="gpt-5.4-nano">gpt-5.4-nano — cheapest, high-volume</option>
          <option value="gpt-5.4-mini">gpt-5.4-mini — stronger, messy input</option>
          <option value="gpt-5.6">gpt-5.6 (Luna) — largest context</option>
        </optgroup>
        <optgroup label="GPT-4 (older)">
          <option value="gpt-4o-mini">gpt-4o-mini</option>
          <option value="gpt-4o">gpt-4o</option>
          <option value="gpt-4.1-mini">gpt-4.1-mini</option>
        </optgroup>
      </select>
    </div>
    <p class="ai-set-note">Optional. Your key is stored in this browser. When you request AI assistance, your key, input and any note are sent directly to OpenAI.</p>`;
  const key = root.querySelector('.ai-set-key'), model = root.querySelector('.ai-set-model');
  key.value = getKey(); model.value = getModel();
  key.addEventListener('change', () => setKey(key.value.trim()));
  model.addEventListener('change', () => setModel(model.value));
}

// The model EXTRACTS values as written and labels their unit + basis; it does NOT convert units or
// do arithmetic (LLMs are unreliable at both). itemsToReviewRows then divides row-totals by qty and
// the review/commit pipeline converts to canonical inch/lb — deterministically, in code. Groups are
// optional free-text tags. Unknown fields are guessed conservatively, never invented wholesale.
export const SYSTEM_PROMPT = [
  'You convert freeform cargo/freight text OR tabular manifests (CSV / TSV / spreadsheet) into structured shipment rows for a load planner.',
  'Return ONLY a JSON object of the form: {"items":[{"qty":<int>,"description":<string>,"l":<number>,"w":<number>,"h":<number>,"dimUnit":"in|cm|mm|m","weight":<number|null>,"weightUnit":"lb|kg","weightBasis":"perPiece|total","group":<string>,"master":<string>,"stackable":<bool>,"maxStackLayers":<int|null>,"maxStackLayersAlt":<int|null>,"stackNote":<string>}]}.',
  'CRITICAL: EXTRACT numbers exactly as written — do NOT convert units and do NOT do any arithmetic yourself. The app converts units and divides totals. Your only job is to read each value and label its unit + basis correctly.',
  'qty = the number of identical pieces in the row; default 1 if unspecified. description = a short human label; use "General cargo" if none is given.',
  'l, w, h = the three dimensions exactly as written. Set "dimUnit" to their unit: "in", "cm", "mm" or "m" (read it from a column header like "Dimensions in inches"; default "in").',
  'A cell like "12 @ 51 X 49 X 31" means qty 12 at 51 x 49 x 31 — put 51/49/31 in l/w/h and 12 in qty.',
  'weight = the weight number exactly as written (do NOT multiply or divide it). Set "weightUnit" from the source: kg/kgs/kilograms → "kg", lb/lbs/pounds → "lb" (default "lb").',
  'Set "weightBasis": use "total" when the weight is the TOTAL for the whole row / all qty pieces combined (e.g. a column titled "Total weight for row"), or "perPiece" when it is the weight of a SINGLE piece / pallet / unit. When unsure, use "perPiece".',
  'group ties pieces from the same shipment together (tier 2); use "" when there is none. master is the top-level consolidation id (tier 1); use "" when there is none.',
  '',
  'STACKABILITY — read a "loading mode" / "stackable" column when present (values are often bilingual):',
  '  "stackable" = whether anything may be placed on top. "non-stackable" / "不可堆叠" / "no stack" ⇒ stackable=false. Otherwise stackable=true.',
  '  "maxStackLayers" = how many layers of this piece may self-stack, counted as TOTAL layers INCLUDING the base (2 = two high). Read it from text like "self-stack 2 layers" / "自叠两层" (两=2, 三=3). Non-stackable ⇒ maxStackLayers 1. Unknown ⇒ null.',
  '  CONFLICT: if ONE cell gives TWO DIFFERENT counts (e.g. Chinese "自叠两层" = 2 and English "three layers" = 3), do NOT silently pick one. Put the LOWER count in maxStackLayers, the OTHER in maxStackLayersAlt, and the raw cell text in stackNote. When there is no conflict, set maxStackLayersAlt=null and stackNote="".',
  '',
  'ROW FIDELITY (important): for a table with a header row, emit EXACTLY ONE item per CARGO row — never count the header row, and never add, drop, merge, or duplicate cargo rows. A TOTAL, SUBTOTAL or other summary row (it adds up the rows above it, and usually has no dimensions) is NOT a cargo row: do not emit it. Preserve each row’s qty. Emit MORE than one item from a SINGLE row ONLY when that one row itself lists several distinct sizes (e.g. "2 @ … , 1 @ …"). The number of items you return must equal the number of cargo rows (accounting for any such multi-size rows).',
  'TABULAR INPUT WITH A HEADER ROW — map columns by their HEADER NAME, not by position:',
  '  a "Group" column → master (tier 1). a "Sub-group" column → group (tier 2). "Qty"/"Quantity"/"Pieces" → qty. '
    + '"Description"/"Commodity" → description. a "Dimensions" column → l/w/h (+ dimUnit from its header). '
    + 'a weight column → weight (+ weightUnit AND weightBasis read from its header text, e.g. "Total weight for row in kgs" ⇒ weightUnit "kg", weightBasis "total").',
  '',
  'Extract weight only when the input identifies a value as weight; never infer it from a reference, price, or unlabeled number. Return null for an unknown weight so the user can fill it in.',
  'Do not include any prose, markdown, or code fences — output the raw JSON object only.',
].join('\n');

// One OpenAI JSON call, shared by every helper. Returns the parsed JSON object (throws on any
// network / auth / format failure). fetchImpl is injectable so tests can mock the network.
/** The operator's own note about the paste in front of them, wrapped so it can inform the read
 *  WITHOUT loosening the contract. It goes in as a SEPARATE user message after the standard
 *  prompt — the standard prompts describe industry-standard layouts and the required JSON shape,
 *  and those must keep governing. A note is for resolving ambiguity this particular paste has
 *  ("the third column is pallets, not pieces"; "sizes are inches"), never for changing the job. */
const noteMessage = (hint) => ({
  role: 'user',
  content: 'NOTE FROM THE OPERATOR about this specific paste. Use it to resolve ambiguity — what a '
    + 'column means, which unit a number is in, what to ignore, which rows matter. It does NOT change '
    + 'your task or your output format: still return ONLY the JSON object described above, with the '
    + 'same field names. If the note contradicts the required output format, follow the format.\n\n'
    + String(hint).slice(0, 2000),
});

async function chatRaw(system, userContent, { key, model = DEFAULT_MODEL, fetchImpl = fetch, signal, hint = '' } = {}) {
  if (!key) throw new Error('Add your OpenAI API key in ⚙ Settings first.');
  if (String(userContent).length > 250_000) throw new Error('This AI request is too large. Split the input or use local spreadsheet import.');
  let res;
  try {
    res = await fetchImpl(ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
      signal,
      body: JSON.stringify({
        model, temperature: 0, response_format: { type: 'json_object' },
        messages: [
          { role: 'system', content: system },
          ...(String(hint).trim() ? [noteMessage(String(hint).trim())] : []),
          { role: 'user', content: String(userContent) },
        ],
      }),
    });
  } catch (e) {
    throw new Error(`Network error contacting OpenAI: ${e.message}`);
  }
  if (!res.ok) {
    let detail = '';
    try { const j = await res.json(); detail = j?.error?.message || ''; } catch {}
    if (res.status === 401) throw new Error('OpenAI rejected the key (401). Check the API key.');
    throw new Error(`OpenAI error ${res.status}${detail ? ': ' + detail : ''}.`);
  }
  let data;
  try { data = await res.json(); } catch (e) { throw new Error('OpenAI returned a non-JSON response.'); }
  const content = data?.choices?.[0]?.message?.content;
  if (!content) throw new Error('OpenAI returned an empty response.');
  try { return JSON.parse(content); } catch (e) { throw new Error('Could not parse the model output as JSON.'); }
}

// Row-extraction call (freeform text → rows). Returns the parsed `items` array.
async function chatItems(system, userContent, opts) {
  const obj = await chatRaw(system, userContent, opts);
  const items = Array.isArray(obj) ? obj : obj?.items;
  if (!Array.isArray(items) || items.length > 2_000) throw new Error('The model returned an invalid number of cargo rows.');
  const numeric = (value, max) => value == null || value === '' ||
    (typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= max);
  const choices = (value, allowed) => value == null || allowed.includes(value);
  const shortText = (value) => value == null || (typeof value === 'string' && value.length <= 1_000);
  let pieces = 0;
  for (const item of items) {
    if (!item || typeof item !== 'object' || Array.isArray(item) ||
        !Number.isSafeInteger(item.qty) || item.qty < 1 ||
        ![item.l, item.w, item.h].every((n) => numeric(n, 250_000) &&
          (typeof n !== 'number' || toCanonLength(n, item.dimUnit || 'in') <= 10_000)) ||
        !numeric(item.weight, 10_000_000) ||
        (typeof item.weight === 'number' && toCanonWeight(item.weight, item.weightUnit || 'lb') > 10_000_000) ||
        !choices(item.dimUnit, ['in', 'cm', 'mm', 'm']) || !choices(item.weightUnit, ['lb', 'kg']) ||
        !choices(item.weightBasis, ['perPiece', 'total']) || !choices(item.kind, ['carton', 'other']) ||
        !choices(item.stackable, [true, false]) ||
        ![item.maxStackLayers, item.maxStackLayersAlt].every((n) => n == null || (Number.isSafeInteger(n) && n > 0 && n <= 1_000)) ||
        ![item.description, item.group, item.master, item.stackNote].every(shortText)) {
      throw new Error('The model returned invalid cargo data. Correct the input or use local spreadsheet import.');
    }
    pieces += item.qty;
    if (pieces > 20_000) throw new Error('The model returned too many pieces. Split the intake and review the quantities.');
  }
  return items;
}

/**
 * Ask OpenAI to structure freeform `text` (or a pasted spreadsheet) into cargo rows.
 * @param {string} text  freeform manifest / description / TSV
 * @param {{key:string, model?:string, fetchImpl?:Function, signal?:AbortSignal, hint?:string}} opts
 *        hint = the operator's free-text note about this paste (see noteMessage)
 * @returns {Promise<Array>} extract-shape items (see SYSTEM_PROMPT)
 */
export async function parseWithAI(text, opts = {}) {
  if (!String(text).trim()) throw new Error('Nothing to parse — type or paste some text.');
  const items = await chatItems(SYSTEM_PROMPT, String(text), opts);
  if (!items.length) throw new Error('The model found no cargo rows in that text.');
  return items;
}

// STRUCTURE MODE (the good idea): don't ask the model to read every row — ask it to read the table's
// SHAPE (which column is what + the units), then Loadnado's own deterministic parser extracts every
// row from that mapping. The model sees only the header + a few sample rows, so it can't miscount and
// costs almost nothing. Reserved for tables whose headers the built-in mapper can't recognise.
export const MAP_SYSTEM_PROMPT = [
  'You are given the HEADER row and a few SAMPLE data rows of a cargo/freight manifest table, as JSON:',
  '  {"header":["Packaging","QTY",...],"sampleRows":[["plywood case","1",...], ...]}.',
  'Columns are 0-indexed by their position in "header". Identify WHICH COLUMN INDEX holds each field.',
  'Do NOT extract or return the data rows — return ONLY the column mapping and the units. This is a schema task.',
  'Return ONLY a JSON object: {"columns":{"qty":<int|null>,"description":<int|null>,"l":<int|null>,"w":<int|null>,"h":<int|null>,"dims":<int|null>,"weight":<int|null>,"group":<int|null>,"subgroup":<int|null>,"loadmode":<int|null>,"kind":<int|null>},"dimUnit":"in|cm|mm|m|null","weightUnit":"lb|kg|null","weightBasis":"perPiece|total"}.',
  'Field meanings:',
  '  qty = number of pieces per row. description = the commodity / packaging label.',
  '  l, w, h = three SEPARATE dimension columns. dims = a SINGLE column holding all three (e.g. "2250x1500x2310" or an "LxWxH mm" header spanning 3 sub-columns) — set dims to the FIRST of those columns and leave l/w/h null, OR set l/w/h to the three columns and leave dims null. Never set both.',
  '  weight = the weight/gross-weight column. group = the TOP-LEVEL bundle id (Container No. / MAWB / consolidation / master). subgroup = a finer id (sub-group / consignment / HAWB).',
  '  loadmode = a stackability / "loading mode" column (values like "Non-stackable" / "不可堆叠" / "self-stack 2 layers" / "自叠两层").',
  '  kind = a DEDICATED column stating whether the piece is a carton/box vs a pallet/crate (header like "Type" / "Packaging type", values like "Carton" / "Pallet" / "Crate" / "纸箱" / "托盘"). Only set this when such a column genuinely exists — do NOT point it at the general description/commodity column.',
  'dimUnit: read the unit from a dimension header ("LxWxH mm" ⇒ "mm"). weightUnit: from a weight header ("G.W.(kg)" ⇒ "kg"). weightBasis: "total" if the weight header says it is a row/line TOTAL, else "perPiece".',
  'Use null for any field the table does not have. Output raw JSON only — no prose, markdown, or code fences.',
].join('\n');

/**
 * STRUCTURE MODE: ask the model for the table's column mapping (not its rows). Returns a mapping in
 * import-table's internal shape ({field→colIndex, __dimUnit, __weightUnit}) plus the weightBasis, ready
 * to hand straight to toReviewRows() — which does the exact, deterministic row extraction.
 * @param {string[]} header      the header row cells
 * @param {string[][]} sampleRows  a few DATA rows (for disambiguation) — capped at 6 to stay cheap
 * @returns {Promise<{map:object, weightBasis:'perPiece'|'total'}>}
 */
export async function mapTableWithAI(header, sampleRows, opts = {}) {
  const payload = { header: header || [], sampleRows: (sampleRows || []).slice(0, 6) };
  const obj = await chatRaw(MAP_SYSTEM_PROMPT, JSON.stringify(payload), opts);
  const cols = (obj && obj.columns) || obj || {};
  const map = {};
  const n = (header || []).length;
  for (const f of ['qty', 'description', 'l', 'w', 'h', 'dims', 'weight', 'group', 'subgroup', 'loadmode', 'kind']) {
    const v = cols[f];
    if (Number.isInteger(v) && v >= 0 && v < n) map[f] = v; // trust only in-range column indices
  }
  if (map.dims != null) { delete map.l; delete map.w; delete map.h; } // dims and l/w/h are mutually exclusive
  if (['in', 'cm', 'mm', 'm'].includes(obj?.dimUnit)) map.__dimUnit = obj.dimUnit;
  if (['lb', 'kg'].includes(obj?.weightUnit)) map.__weightUnit = obj.weightUnit;
  if (map.description == null && map.dims == null && map.l == null) throw new Error('The model could not identify the table columns.');
  return { map, weightBasis: obj?.weightBasis === 'total' ? 'total' : 'perPiece' };
}

// Editing the ALREADY-parsed review rows with a plain-language instruction ("delete rows with no
// weight", "set group to ACME for the SHAE rows", "make everything per pallet"). The AI gets the
// current rows + the instruction and returns the edited rows in the SAME extract shape.
export const EDIT_SYSTEM_PROMPT = [
  'You edit a JSON array of cargo rows for a load planner according to a plain-language instruction.',
  'Input is a JSON object: {"rows":[...],"instruction":"..."}. Each row has: {qty,description,l,w,h,dimUnit,weight,weightUnit,weightBasis,group,master,kind}.',
  'Return ONLY {"items":[...]} — the edited rows in the SAME shape and field names. Keep every field you are not changing EXACTLY as given — this INCLUDES "kind": never touch it unless the instruction is specifically about cargo type / carton vs pallet.',
  'Apply the instruction faithfully: you may change values, add rows, delete rows, split or merge rows, set group/master, relabel units, etc.',
  'Field meanings: dimUnit ∈ in|cm|mm|m; weightUnit ∈ lb|kg; weightBasis ∈ perPiece|total (whether "weight" is one piece or the whole row); "group" is the sub-group / consignment, "master" is the top-level group / consolidation; "kind" ∈ carton|other (carton = tippable box, other = crate/pallet-ready, rigid).',
  'Do NOT convert units unless the instruction explicitly asks; keep numbers as written and only change what the instruction calls for.',
  'Output raw JSON only — no prose, markdown, or code fences.',
].join('\n');

/**
 * Apply a natural-language edit to the current review rows.
 * @param {Array} rows  current rows in extract shape
 * @param {string} instruction
 * @returns {Promise<Array>} edited rows (extract shape)
 */
export async function editRowsWithAI(rows, instruction, opts = {}) {
  if (!instruction || !instruction.trim()) throw new Error('Type an instruction first.');
  if (!Array.isArray(rows) || !rows.length) throw new Error('Nothing to edit — parse some rows first.');
  const items = await chatItems(EDIT_SYSTEM_PROMPT, JSON.stringify({ rows, instruction: String(instruction) }), opts);
  if (!items.length) throw new Error('The edit removed every row — nothing to review.');
  return items;
}

/** Map OpenAI items to the importer's review-row shape. The AI only EXTRACTS values + labels their
 *  unit/basis; the arithmetic (a row TOTAL split across its qty) is done HERE in code — deterministic,
 *  not left to the model. Dimensions/weight stay in their SOURCE units (in/cm/mm/m, lb/kg) with a
 *  per-row unit dropdown, exactly like the CSV path; the commit step converts to canonical inch/lb. */
export function itemsToReviewRows(items) {
  const LEN = ['in', 'cm', 'mm', 'm'], WT = ['lb', 'kg'];
  return items.map((it) => {
    const n = (v) => { const x = parseFloat(v); return Number.isFinite(x) && x > 0 ? x : ''; };
    const qty = Math.max(1, parseInt(it.qty, 10) || 1);
    const dimUnit = LEN.includes(it.dimUnit) ? it.dimUnit : 'in';
    const weightUnit = WT.includes(it.weightUnit) ? it.weightUnit : 'lb';
    const l = n(it.l), w = n(it.w), h = n(it.h);
    let weight = n(it.weight);
    // A weight the model flagged as the row TOTAL is divided across the qty pieces (per piece).
    if (weight !== '' && it.weightBasis === 'total' && qty > 0) weight = Math.round((weight / qty) * 100) / 100;
    const group = (it.group || '').toString().trim();     // tier 2 (sub-group / consignment / HAWB)
    const master = (it.master || '').toString().trim();   // tier 1 (group / consolidation / MAWB)
    // Stackability (independent of weight): stackable=false → nothing on top; maxStackLayers = total
    // layers incl. base. A bilingual conflict (2 vs 3) is carried as a flag, defaulting to the lower.
    const layers = Number.isInteger(it.maxStackLayers) && it.maxStackLayers > 0 ? it.maxStackLayers : null;
    const bearsLoad = it.stackable === false ? false : true;
    const altLayers = Number.isInteger(it.maxStackLayersAlt) && it.maxStackLayersAlt > 0 ? it.maxStackLayersAlt : null;
    const stackConflict = (altLayers != null && altLayers !== layers)
      ? { primary: layers, alt: altLayers, note: (it.stackNote || '').toString().trim() } : null;
    const warnings = [];
    if (l === '' || w === '' || h === '') warnings.push('missing L/W/H');
    if (weight === '') warnings.push('missing weight');
    const provenance = { source: 'ai' };
    if (group) provenance.consignmentRef = group;
    if (master) provenance.consolidationRef = master;
    // Only carried when a caller actually sent 'kind' (editRowsWithAI's round-trip) and the model
    // echoed a recognized value back — absent/invalid means "no opinion", so the review row omits
    // it and the pill falls back to its own default, same as every other kind source in the app.
    const kind = it.kind === 'carton' || it.kind === 'other' ? it.kind : null;
    return {
      qty,
      description: (it.description || '').toString().trim(),
      l, w, h, weight,
      dimUnit, weightUnit, // source units — per-row dropdowns; commit converts to canonical
      // stack rating: maxStackLayers=1 when non-stackable (nothing on top), else the stated cap (or null).
      maxStackLayers: bearsLoad ? layers : 1,
      bearsLoad,
      stackConflict,
      ...(kind && { kind }),
      provenance,
      warnings,
    };
  });
}
