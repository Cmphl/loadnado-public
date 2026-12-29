// core/import-table.js — parse a CSV/TSV packing list and map its columns to cargo
// fields. Pure logic (no DOM): the UI feeds the mapped rows into the same review-before-
// commit table the paste importer uses. Delimiter is auto-detected; a combined L×W×H
// column is split; unmapped/invalid rows are flagged so the review step can fix them.

import { isLegacyExampleRow } from './intake-template.js';

/** RFC-ish CSV parser: quotes, "" escapes, quoted newlines; delimiter auto-detected
 *  (comma / tab / semicolon). Returns an array of rows (arrays of string cells). */
export function parseDelimited(text, { delimiter = 'auto', keepBlanks = false, maxRows = Infinity, maxColumns = Infinity, strict = false } = {}) {
  text = String(text).replace(/^﻿/, ''); // strip BOM
  const firstLine = (text.split(/\r?\n/).find((l) => l.trim()) || '');
  const count = (ch) => (firstLine.split(ch).length - 1);
  const delim = delimiter === 'auto' ? [[',', count(',')], ['\t', count('\t')], [';', count(';')]].sort((a, b) => b[1] - a[1])[0][0] : delimiter;
  const rows = []; let row = []; let field = ''; let inQ = false;
  const pushField = () => {
    if (row.length >= maxColumns) throw new Error('The table exceeds the column limit.');
    row.push(field);
    field = '';
  };
  const pushRow = () => {
    if (rows.length >= maxRows) throw new Error('The table exceeds the row limit.');
    pushField();
    rows.push(row);
    row = [];
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQ) {
      if (c === '"') { if (text[i + 1] === '"') { field += '"'; i++; } else inQ = false; }
      else field += c;
    } else if (c === '"') inQ = true;
    else if (c === delim) pushField();
    else if (c === '\r') { /* skip */ }
    else if (c === '\n') pushRow();
    else field += c;
  }
  if (strict && inQ) throw new Error('The table ends inside a quoted value. Check the source or delimiter.');
  if (field.length || row.length) pushRow();
  return keepBlanks ? rows : rows.filter((r) => r.some((c) => c.trim() !== ''));
}

const FIELD_KEYS = {
  qty: ['qty', 'quantity', 'count', 'pcs', 'pieces', 'num'],
  description: ['description', 'desc', 'item', 'name', 'cargo', 'commodity', 'product', 'packaging', 'package', 'pkg'],
  // Unit columns are matched BEFORE weight/dims so "weight unit" / "dim unit" headers claim these,
  // not the weight/dims fields by substring.
  dimunit: ['dimunit', 'dimensionunit', 'lengthunit', 'dimuom', 'lengthuom'],
  wtunit: ['weightunit', 'wtunit', 'massunit', 'weightuom', 'wtuom'],
  l: ['l', 'length', 'len', 'long'],
  w: ['w', 'width', 'wid'],
  h: ['h', 'height', 'hgt', 'ht', 'tall'],
  dims: ['dims', 'dimension', 'dimensions', 'lxwxh', 'lwh', 'lwxh', 'measurement', 'measurements', 'size'],
  weight: ['weight', 'wt', 'wgt', 'mass'],
  // Sub-group (tier 2) is listed BEFORE group so a "sub-group" / "hawb" header can't fall into the
  // tier-1 bucket by substring ("subgroup" contains "group"). group = tier 1 (the top-level bundle).
  subgroup: ['subgroup', 'sub', 'consignment', 'hawb', 'houseref', 'house', 'shipper', 'consignee', 'destination', 'dest', 'ref', 'order', 'po'],
  group: ['group', 'consolidation', 'mawb', 'master', 'container', 'containerno', 'containernumber', 'cntr', 'cntrno'],
  loadmode: ['loadingmode', 'loadmode', 'stackable', 'stacking', 'stackrating', 'stack'],
  // Carton vs pallet/crate — a DEDICATED type column, not inferred from the description text (that's
  // a separate, unbuilt AI-inference feature; this only reads an explicit "Type"-style column).
  kind: ['cargotype', 'packagetype', 'packagingtype', 'pallettype', 'loadingtype', 'type'],
};

// Numeral words → count, for reading layer ratings out of free-text loading-mode cells.
const CN_NUM = { 一: 1, 两: 2, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6 };
const EN_NUM = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6 };

/**
 * Parse a "loading mode" cell → stack rating. Returns null when it says nothing about stacking.
 *   { bearsLoad, maxStackLayers (TOTAL incl. base | null), stackConflict:{primary,alt,note}|null }
 * "non-stackable" ⇒ bearsLoad false, 1 layer. A self-stack count is read from digits / English words /
 * Chinese numerals before 层/layers/high/tier. If the SAME cell gives TWO different counts (e.g.
 * 两层=2 and "three layers"=3) they are surfaced as a conflict (lower primary, higher alt) — never
 * silently resolved.
 */
export function parseLoadMode(text) {
  const s = String(text ?? '').trim();
  if (!s) return null;
  const low = s.toLowerCase();
  if (/non[\s-]*stack|not\s*stack|no\s*stack|do\s*not\s*stack|不可(堆叠|叠)/.test(low) || /不可(堆叠|叠)/.test(s)) {
    return { bearsLoad: false, maxStackLayers: 1, stackConflict: null };
  }
  const counts = new Set();
  for (const m of low.matchAll(/(\d+)\s*(?:layers?|high|tier|层)/g)) counts.add(parseInt(m[1], 10));
  for (const m of low.matchAll(/\b(one|two|three|four|five|six)\s*(?:layers?|high|tier)\b/g)) counts.add(EN_NUM[m[1]]);
  for (const m of s.matchAll(/([一两二三四五六])\s*层/g)) counts.add(CN_NUM[m[1]]);
  const arr = [...counts].filter((n) => n > 0).sort((a, b) => a - b);
  if (!arr.length) return null; // stackable but no explicit cap stated
  if (arr.length >= 2) return { bearsLoad: true, maxStackLayers: arr[0], stackConflict: { primary: arr[0], alt: arr[arr.length - 1], note: s } };
  return { bearsLoad: true, maxStackLayers: arr[0], stackConflict: null };
}
const clean = (s) => String(s).toLowerCase().replace(/[^a-z0-9]/g, '');

// Real packing lists name the unit IN the header: "L (in)", "LWH - inches", "G.W.(kg)". Two separate
// things have to come out of that — WHICH FIELD the column is, and WHAT UNIT its numbers are in — and
// the unit text gets in the way of the first. "LWH - inches" cleans to "lwhinches", which matches no
// dimension keyword at all, so the column went unmapped and the operator had to point it at L×W×H by
// hand; "L (in)" cleans to "lin", which likewise matches nothing.
//
// So strip a trailing unit for MATCHING purposes only, and read the unit off the ORIGINAL header.
// The strip requires a real separator before the unit — a bracket, dash, comma or slash — because a
// bare suffix match would eat the end of ordinary words ("item" ends in "m", "total" in "l").
const UNIT_SUFFIX = /\s*[([\-–—,/]\s*(?:in|inch|inches|"|cm|centimet(?:er|re)s?|mm|millimet(?:er|re)s?|m|met(?:er|re)s?|ft|feet|kg|kgs|kilograms?|lb|lbs|pounds?)\s*[)\]]?\s*$/i;
const stripUnitSuffix = (h) => { const out = String(h ?? '').replace(UNIT_SUFFIX, '').trim(); return out || String(h ?? ''); };

/** Parse a "Type"-style cell → 'carton' | 'other' | null (says nothing recognizable). Deliberately
 *  narrow, explicit keywords only — no inference from a general description field; that ambiguity
 *  (does "plywood case" mean carton or crate?) is a separate, unbuilt feature. */
export function parseCargoKind(text) {
  const s = String(text ?? '').trim();
  if (!s) return null;
  const low = s.toLowerCase();
  if (/carton|corrugated\s*box|纸箱/.test(low)) return 'carton';
  if (/pallet|crate|skid|wood(en)?\s*case|栈板|托盘|木箱/.test(low)) return 'other';
  return null;
}
// Normalise free-text unit cells to the canonical option values used across the app.
const LEN_UNIT = { in: 'in', inch: 'in', inches: 'in', '"': 'in', cm: 'cm', centimeter: 'cm', centimetre: 'cm', mm: 'mm', millimeter: 'mm', millimetre: 'mm', m: 'm', meter: 'm', metre: 'm', meters: 'm', metres: 'm' };
const WT_UNIT = { lb: 'lb', lbs: 'lb', pound: 'lb', pounds: 'lb', kg: 'kg', kgs: 'kg', kilo: 'kg', kilos: 'kg', kilogram: 'kg', kilograms: 'kg' };
export const normLenUnit = (s) => LEN_UNIT[String(s ?? '').trim().toLowerCase()] || null;
export const normWtUnit = (s) => WT_UNIT[String(s ?? '').trim().toLowerCase()] || null;

/**
 * Units named in the header text, for whichever columns `map` points at. Separate from
 * detectMapping so the SAME sniff runs when the operator re-points a column by hand in the review
 * strip — without that, remapping "LWH - inches" to L×W×H silently dropped the "inches" and the
 * rows fell back to the panel's default (cm), turning a 49" pallet into a 49 cm one with nothing
 * on screen to show it happened.
 * @param {string[]} header raw header cells
 * @param {Object} map      {field: columnIndex}
 * @returns {{__dimUnit?:string, __weightUnit?:string}}
 */
export function unitsFromHeader(header, map) {
  const out = {};
  // Read the RAW header, lowercased but with its punctuation intact. clean() would collapse
  // "L (in)" to "lin", where the unit is no longer a word and can't be matched without also
  // matching every header that happens to end in those letters. The separators ARE the signal.
  const textOf = (i) => (i == null ? '' : String(header[i] ?? '').toLowerCase());
  const wt = textOf(map.weight);
  if (/\bkgs?\b|kilogram|\bkilos?\b/.test(wt)) out.__weightUnit = 'kg';
  else if (/\blbs?\b|\bpounds?\b/.test(wt)) out.__weightUnit = 'lb';
  // Any dimension-bearing column can carry the unit — a merged "LxWxH mm" header, or just the L of a
  // separate L/W/H trio ("L (in)", "W", "H"). First one that names a unit wins. Longest-first, so
  // "mm"/"cm" are never read as a stray "m" and "inches" is never read as something else.
  for (const f of ['dims', 'l', 'w', 'h']) {
    const h = textOf(map[f]); if (!h) continue;
    const u = /\bmm\b|millimet/.test(h) ? 'mm'
      : /\bcm\b|centimet/.test(h) ? 'cm'
      : /\binch(es)?\b|\bin\b|"/.test(h) ? 'in'
      : /\bm\b|\bmet(er|re)s?\b/.test(h) ? 'm'
      : null;
    if (u) { out.__dimUnit = u; break; }
  }
  return out;
}

/** Map header columns to fields. Exact match first, then substring for multi-char keys;
 *  each column is claimed by at most one field. Returns { field: columnIndex }. */
export function detectMapping(header) {
  const norm = header.map((h) => clean(stripUnitSuffix(h)));
  const map = {};
  const taken = new Set();
  for (const [field, keys] of Object.entries(FIELD_KEYS)) {
    const ks = keys.map(clean);
    let idx = norm.findIndex((n, i) => !taken.has(i) && ks.includes(n));
    if (idx < 0) idx = norm.findIndex((n, i) => !taken.has(i) && ks.some((k) => k.length > 2 && n.includes(k)));
    if (idx >= 0) { map[field] = idx; taken.add(idx); }
  }
  // Gross-weight fallback: headers like "G.W.(kg)" / "GW" / "Gross Weight" that the keyword pass misses.
  if (map.weight == null) {
    const i = norm.findIndex((n, i) => !taken.has(i) && (/^gw/.test(n) || n.includes('grossweight') || n.includes('grosswt') || n.includes('netweight')));
    if (i >= 0) { map.weight = i; taken.add(i); }
  }
  // Merged dimensions header: ONE "LxWxH" (or "Dimensions") cell spanning three columns, with the two
  // header cells after it empty (a common spreadsheet merge). Spread it onto L/W/H so all three map.
  // Done BEFORE the unit sniff so the merged column is still visible to it as `dims`… except that
  // spreading deletes map.dims, so remember which column carried the header text.
  let dimHeaderCol = map.dims;
  if (map.dims != null && map.l == null && map.w == null && map.h == null) {
    const d = map.dims;
    if (norm[d + 1] === '' && norm[d + 2] === '' && !taken.has(d + 1) && !taken.has(d + 2)) {
      map.l = d; map.w = d + 1; map.h = d + 2; taken.add(d + 1); taken.add(d + 2); delete map.dims;
    }
  }
  // Units named in the header ("…(kg)", "LWH - inches"). One shared sniff, so a hand-remapped column
  // gets exactly the same treatment (see unitsFromHeader).
  Object.assign(map, unitsFromHeader(header, { ...map, dims: map.dims ?? dimHeaderCol }));
  return map;
}

const num = (v) => { const n = parseFloat(String(v).replace(/[^0-9.\-]/g, '')); return Number.isFinite(n) ? n : null; };
const splitDims = (s) => { const p = String(s).split(/[×xX*,\s]+/).map(num).filter((n) => n != null); return p.length === 3 ? p : null; };

/**
 * Turn data rows (below the header) into review-row objects shaped like the paste
 * importer's rows: { qty, description, l, w, h, weight, provenance:{consignmentRef}, warnings }.
 * Missing/invalid dims or weight are left blank + flagged for the review step.
 */
export function toReviewRows(dataRows, map) {
  return dataRows.flatMap((cells) => {
    const at = (f) => (map[f] != null ? cells[map[f]] : undefined);
    let l = num(at('l')), w = num(at('w')), h = num(at('h'));
    if ((l == null || w == null || h == null) && map.dims != null) {
      const d = splitDims(at('dims')); if (d) [l, w, h] = d;
    }
    const description = (at('description') || '').toString().trim();
    // A total label can sit in ANY column — on many packing lists "TOTAL" is in the first one, which
    // may be mapped to qty, where the word would otherwise vanish. So look at every cell.
    const totalLabel = cells.some((c) => isTotalLabel(c));
    const qtyGiven = num(at('qty')) != null;
    // A row with no description and no dimensions is not a cargo line. It used to be dropped here,
    // unseen — which kept a "12 … 10872" footer from becoming a phantom piece, but also threw away
    // the most useful check an import has: does the total add up? A row carrying a quantity, a weight
    // or a total label is kept, so flagExclusions can check its arithmetic and SHOW it excluded. Only
    // a row with none of those — a stray note in an unmapped column — is noise and still dropped.
    if (!description && l == null && w == null && h == null
      && !totalLabel && !qtyGiven && num(at('weight')) == null) return [];
    const qty = Math.max(1, parseInt(num(at('qty')) ?? 1, 10) || 1);
    const weight = num(at('weight'));
    const tier1 = (at('group') || '').toString().trim();     // Group (tier 1 / consolidation)
    const tier2 = (at('subgroup') || '').toString().trim();  // Sub-group (tier 2 / consignment)
    const warnings = [];
    if (l == null || w == null || h == null) warnings.push('missing L/W/H');
    if (weight == null || weight <= 0) warnings.push('missing weight');
    const provenance = {};
    if (tier1) provenance.consolidationRef = tier1;
    if (tier2) provenance.consignmentRef = tier2;
    const dimUnit = normLenUnit(at('dimunit')) || map.__dimUnit || null;   // per-row col, else header-embedded unit
    const wtUnit = normWtUnit(at('wtunit')) || map.__weightUnit || null;
    const lm = map.loadmode != null ? parseLoadMode(at('loadmode')) : null; // stack rating from the sheet
    const kind = map.kind != null ? parseCargoKind(at('kind')) : null;       // carton vs pallet/crate, from a dedicated column
    return {
      qty,
      description,
      l: l ?? '', w: w ?? '', h: h ?? '', weight: weight ?? '',
      ...(dimUnit && { dimUnit }), ...(wtUnit && { weightUnit: wtUnit }),
      ...(lm && { maxStackLayers: lm.maxStackLayers, bearsLoad: lm.bearsLoad, stackConflict: lm.stackConflict }),
      ...(kind && { kind }),
      ...(totalLabel && { totalLabel: true }),
      qtyGiven,
      provenance,
      warnings,
    };
  });
}

/** Human-readable summary of the detected mapping for the review header. */
export function mappingNote(header, map) {
  const parts = Object.entries(map).filter(([f]) => !f.startsWith('__')).map(([f, i]) => `${f}←“${header[i]}”`);
  const missing = ['l', 'w', 'h', 'weight'].filter((f) => map[f] == null && !(f !== 'weight' && map.dims != null));
  let s = parts.length ? `Mapped ${parts.join(', ')}.` : 'No columns auto-mapped — fill the rows below.';
  if (missing.length) s += ` Couldn’t find: ${missing.join(', ')} — edit rows below.`;
  return s;
}

// A cell that LABELS a total: "TOTAL", "Total:", "Totals", "Sub-total", "Grand total", "Total 12 pkgs",
// "SUM", or the Chinese 合计 / 小计 / 总计 / 共计. The lookahead refuses a total followed by a WORD, so a
// product called "Total Station" is not a label — a label alone never excludes anything anyway; the
// arithmetic has to agree (flagExclusions).
const TOTAL_LABEL = /^\s*(?:grand\s*)?(?:sub[\s-]*)?totals?\b(?!\s*[a-z])|^\s*sum\b(?!\s*[a-z])|合计|合計|小计|小計|总计|總計|共计|共計/i;
export const isTotalLabel = (s) => TOTAL_LABEL.test(String(s ?? ''));

/** Does a detected column map look like a cargo table — i.e. did it find the dimensions? A pasted
 *  table that maps no dimensions is prose or some other list, and must not be read as cargo. */
export function looksLikeCargoTable(map) {
  return !!map && ((map.l != null && map.w != null && map.h != null) || map.dims != null);
}

/**
 * Mark review rows that should NOT be imported, with the reason, WITHOUT removing them. Every import
 * path ends in the same review table, so this runs once there and covers them all. An excluded row
 * stays on screen, struck through, saying why, with a one-click include — a row is never dropped
 * silently, because the failure this guards against (importing what isn't cargo) has a twin
 * (losing a line that was), and only a visible exclusion lets the operator catch the second.
 * Returns new row objects; the input is not mutated.
 */
export function flagExclusions(rows) {
  const out = (rows || []).map((r) => {
    if (r?.excluded) return r;
    if (isLegacyExampleRow(r)) {
      return { ...r, excluded: { code: 'legacyExample', reason: 'Matches the example row from an older Loadnado template' } };
    }
    return r;
  });
  flagTotals(out);
  return out;
}

const numOr = (v) => (v === '' || v == null || !Number.isFinite(+v) ? null : +v);
const hasDims = (r) => [r.l, r.w, r.h].every((v) => numOr(v) != null && +v > 0);
const close = (a, b) => a != null && b != null && Math.abs(a - b) <= Math.max(0.5, Math.abs(b) * 0.005);
const fmtN = (n) => (Math.round(n * 100) / 100).toLocaleString('en-US');

/**
 * TOTAL / SUBTOTAL rows. Two steps, and only the combination excludes:
 *   SUSPECT — the row is labelled a total (any cell), or it has no description and no dimensions but
 *             carries a number;
 *   CHECK   — in CODE, not by a model (LLMs are unreliable at arithmetic — see ui/ai.js): does its
 *             quantity, or its weight, equal the sum of the cargo rows above it? Weight is tried both
 *             as line totals (Σ weight) and per piece (Σ qty × weight), since either basis reaches
 *             here; within 0.5% for rounding. Two scopes: the rows since the previous total (a
 *             subtotal) and all rows above (a grand total).
 * Suspected and it adds up → excluded, with the evidence. Suspected but it doesn't add up → KEPT, with
 * a visible warning: a total that disagrees with its rows is the clearest sign a line is missing or
 * misread. A row that merely equals a sum, unlabelled and with real dimensions, is never touched — a
 * genuine line can coincide with a sum. Mutates `out`'s slots with fresh row objects, never the rows.
 */
function flagTotals(out) {
  const isTotal = new Set();
  let blockStart = 0;
  for (let i = 0; i < out.length; i++) {
    const r = out[i];
    if (!r || r.excluded) continue;
    const labelled = !!r.totalLabel || isTotalLabel(r.description)
      || isTotalLabel(r.provenance?.consolidationRef) || isTotalLabel(r.provenance?.consignmentRef);
    const qtyKnown = r.qtyGiven !== false;
    const w = numOr(r.weight);
    const bare = !String(r.description ?? '').trim() && !hasDims(r) && (qtyKnown || w != null);
    if (!labelled && !bare) continue;

    const sumOf = (from) => {
      const part = [];
      for (let j = from; j < i; j++) if (out[j] && !out[j].excluded && !isTotal.has(j)) part.push(out[j]);
      const wts = part.map((p) => numOr(p.weight));
      const wComplete = part.length > 0 && wts.every((x) => x != null);
      return {
        n: part.length,
        qty: part.reduce((a, p) => a + (numOr(p.qty) ?? 1), 0),
        wLine: wComplete ? wts.reduce((a, x) => a + x, 0) : null,
        wPiece: wComplete ? part.reduce((a, p, k) => a + (numOr(p.qty) ?? 1) * wts[k], 0) : null,
      };
    };
    const unit = r.weightUnit ? ` ${r.weightUnit}` : '';
    // Name each scope the way an operator would: a subtotal against its own block, a grand total
    // against everything above.
    const rowsWord = (n) => `${n} row${n === 1 ? '' : 's'}`;
    const scopes = blockStart > 0
      ? [{ s: sumOf(blockStart), name: (n) => `the ${rowsWord(n)} since the previous total` },
         { s: sumOf(0), name: (n) => `all ${rowsWord(n)} above` }]
      : [{ s: sumOf(0), name: (n) => `the ${rowsWord(n)} above` }];
    let hit = null;
    for (const { s, name } of scopes) {
      if (!s.n) continue;
      const qOk = qtyKnown && close(numOr(r.qty), s.qty);
      const wOk = w != null && (close(w, s.wLine) || close(w, s.wPiece));
      if (qOk || wOk) {
        const ev = [qOk && `${fmtN(r.qty)} pcs`, wOk && `${fmtN(w)}${unit}`].filter(Boolean).join(' and ');
        hit = `${ev} ${qOk && wOk ? 'match' : 'matches'} the sum of ${name(s.n)}`;
        break;
      }
    }
    if (hit) {
      out[i] = { ...r, excluded: { code: 'total', reason: `Total row — ${hit}` } };
      isTotal.add(i); blockStart = i + 1;
      continue;
    }
    if (!scopes[0].s.n) continue; // nothing above to add up — nothing to say
    // Doesn't add up. Say what it claims and what EACH scope comes to, so the operator can tell a
    // wrong subtotal from a wrong grand total — and go looking for the missing line.
    const came = scopes.filter(({ s }) => s.n).map(({ s, name }) => {
      const v = qtyKnown ? `${fmtN(s.qty)} pcs`
        : s.wPiece != null ? `${fmtN(s.wPiece)}${unit} (${fmtN(s.wLine)}${unit} as line totals)` : null;
      return v && `${name(s.n)} come${s.n === 1 ? 's' : ''} to ${v}`;
    }).filter(Boolean);
    const said = qtyKnown ? `${fmtN(r.qty)} pcs` : w != null ? `${fmtN(w)}${unit}` : 'a number';
    out[i] = { ...r, flag: { code: 'totalMismatch',
      reason: `${labelled ? 'Says total' : 'Looks like a total'}, but doesn't add up — it says ${said}; ${came.join(', and ')}. Check for a missing or misread line` } };
    if (labelled) { isTotal.add(i); blockStart = i + 1; } // a label still closes its block
  }
}
