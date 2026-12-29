import { flagExclusions, isTotalLabel, normLenUnit, normWtUnit, parseCargoKind,
  parseDelimited, parseLoadMode, unitsFromHeader } from './import-table.js';
import { toCanonWeight } from './units.js';
import { columnIndex, MAX_IMPORT_PIECES, MAX_SAMPLE_BYTES, normalizeHeading,
  normalizePattern, validateProfile } from './intake-format.js';

const MAX_ROWS = 2_000;
const NUM = '(?:[0-9]+(?:\\.[0-9]+)?|\\.[0-9]+)';
const MEASURE = new RegExp('^(' + NUM + ')\\s*([a-zA-Z"]*)$');
const DIMENSIONS = new RegExp('^(' + NUM + ')\\s*[x×*х✕✖]\\s*(' + NUM + ')\\s*[x×*х✕✖]\\s*(' + NUM + ')\\s*([a-zA-Z"]*)$', 'i');
const positiveInteger = (value) => /^\d+$/.test(value ?? '') && Number.isSafeInteger(Number(value)) && Number(value) > 0;

export const perPieceWeight = (weight, qty, basis) => basis === 'total' ? weight / qty : weight;

export function sourceTable(sample, profile) {
  if (sample.rows) return sample.rows;
  const text = sample.text ?? '';
  const limits = { keepBlanks: true, maxRows: 3000, maxColumns: 200, strict: true };
  if (profile.delimiter !== 'auto' || profile.row === 1) {
    return parseDelimited(text, { ...limits, delimiter: profile.delimiter });
  }
  // Delimiter discovery starts on the selected table row, not on a title printed above it.
  const line = text.split(/\r?\n/)[profile.row - 1] ?? '';
  const delimiter = [',', '\t', ';'].map((candidate) => ({
    candidate, width: parseDelimited(line, { delimiter: candidate })[0]?.length ?? 0,
  })).sort((a, b) => b.width - a.width)[0].candidate;
  return parseDelimited(text, { ...limits, delimiter });
}

function readUnits(values, header, profile, warnings, dimensions, weight) {
  const len = values.dimunit ? normLenUnit(values.dimunit) : null;
  const wt = values.wtunit ? normWtUnit(values.wtunit) : null;
  const dimSuffix = dimensions.filter(Boolean).map((measure) => measure.unit).filter(Boolean);
  const dimUnits = [...new Set(dimSuffix.map(normLenUnit))];
  const wtSuffix = weight?.unit ? normWtUnit(weight.unit) : null;
  if (values.dimunit && !len || dimUnits.includes(null)) warnings.push('Unknown dimension unit');
  if (values.wtunit && !wt || weight?.unit && !wtSuffix) warnings.push('Unknown weight unit');
  if (dimUnits.length > 1 || len && dimUnits[0] && dimUnits[0] !== len) warnings.push('Conflicting dimension units');
  if (wt && wtSuffix && wtSuffix !== wt) warnings.push('Conflicting weight units');
  const rowLen = dimUnits[0] ?? len;
  const rowWt = wtSuffix ?? wt;
  if (rowLen && header.__dimUnit && rowLen !== header.__dimUnit) warnings.push('Dimension unit differs from the header or record');
  if (rowWt && header.__weightUnit && rowWt !== header.__weightUnit) warnings.push('Weight unit differs from the header or record');
  return { dimUnit: rowLen || header.__dimUnit || profile.dimUnit,
    weightUnit: rowWt || header.__weightUnit || profile.weightUnit };
}

function measure(text) {
  const match = MEASURE.exec(text ?? '');
  return match ? { number: Number(match[1]), unit: match[2] } : null;
}

function makeRow(values, profile, header, sourceLoc) {
  const warnings = [];
  const qty = positiveInteger(values.qty) ? Number(values.qty) : values.qty === undefined && profile.defaultQty ? 1 : '';
  if (!qty) warnings.push('Enter a positive whole quantity');
  const combined = DIMENSIONS.exec(values.dims ?? '');
  const dims = values.dims === undefined
    ? [values.l, values.w, values.h].map(measure)
    : combined ? combined.slice(1, 4).map((number) => ({ number: Number(number), unit: combined[4] })) : [];
  if (dims.length !== 3 || dims.some((dim) => !dim || !Number.isFinite(dim.number) || dim.number <= 0)) warnings.push('Enter positive length, width, and height');
  const weight = measure(values.weight);
  if (!Number.isFinite(weight?.number) || weight.number <= 0) warnings.push('Enter a positive weight');
  const units = readUnits(values, header, profile, warnings, dims, weight);
  const stack = positiveInteger(values.stack) ? { maxStackLayers: Number(values.stack) } : parseLoadMode(values.stack);
  const kind = parseCargoKind(values.kind);
  if (values.kind && !kind) warnings.push('Confirm the unrecognized cargo type');
  if (values.stack && !stack) warnings.push('Confirm the unrecognized stack rating');
  if (stack?.stackConflict) warnings.push('Confirm the conflicting stack rating');
  const provenance = {
    consolidationRef: values.group ?? '', consignmentRef: values.subgroup ?? '',
    ...(positiveInteger(values.pallets) && { palletQty: Number(values.pallets) }),
  };
  return { qty, qtyGiven: values.qty !== undefined, description: values.description ?? '',
    l: dims[0]?.number ?? '', w: dims[1]?.number ?? '', h: dims[2]?.number ?? '', weight: weight?.number ?? '',
    ...units, ...stack, ...(kind && { kind }), provenance, sourceLoc, warnings };
}

function readTable(sample, profile, rules) {
  const table = sourceTable(sample, profile);
  const offset = profile.row - 1;
  const header = table[offset] ?? [];
  if (offset >= table.length) throw new Error('The selected source row is not in the sample.');
  const byHeader = profile.by === 'header';
  const headings = header.map(normalizeHeading);
  const map = Object.fromEntries(rules.map(({ source, field }) => {
    if (!byHeader) return [field, columnIndex(source)];
    const matches = headings.flatMap((heading, index) => heading === normalizeHeading(source) ? [index] : []);
    if (matches.length !== 1) throw new Error((matches.length ? 'Duplicate heading: ' : 'Missing heading: ') + source);
    return [field, matches[0]];
  }));
  const unitHeaders = byHeader ? unitsFromHeader(header, map) : {};
  const dimensionHeaders = byHeader ? ['l', 'w', 'h', 'dims'].filter((key) => map[key] !== undefined)
    .map((key) => unitsFromHeader(header, { [key]: map[key] }).__dimUnit).filter(Boolean) : [];
  if (new Set(dimensionHeaders).size > 1) throw new Error('Mapped dimension headings specify different units.');
  const start = offset + Number(byHeader);
  return table.slice(start).flatMap((cells, index) => {
    if (!cells.some((value) => String(value ?? '').trim())) return [];
    const sourceLoc = 'Row ' + (start + index + 1);
    if (!byHeader && cells.length !== profile.width) {
      throw new Error(sourceLoc + ' has ' + cells.length + ' columns; expected ' + profile.width + '.');
    }
    const values = Object.fromEntries(Object.entries(map).map(([field, col]) => [field, String(cells[col] ?? '').trim()]));
    const row = makeRow(values, profile, unitHeaders, sourceLoc);
    row.totalLabel = cells.some(isTotalLabel);
    return [row];
  });
}

// Match anchored literal separators from left to right. A final text tag may contain separators;
// earlier tags end at the first following separator, not at a backtracking guess.
function matchPattern(rule, source) {
  if (!rule || !source.startsWith(rule.literals[0])) return null;
  const values = {};
  let cursor = rule.literals[0].length;
  for (let index = 0; index < rule.fields.length; index++) {
    const literal = rule.literals[index + 1];
    const last = index === rule.fields.length - 1;
    if (last && literal && !source.endsWith(literal)) return null;
    const end = last ? source.length - literal.length : source.indexOf(literal, cursor);
    if (end < cursor) return null;
    const field = rule.fields[index], value = source.slice(cursor, end).trim();
    if (!value || rule.masks[index] && !rule.masks[index].test(value)) return null;
    if (field !== 'skip') values[field] = value;
    cursor = end + literal.length;
  }
  return values;
}

function manifestLines(text, anchor) {
  if (!anchor) return text.split(/\r?\n/).map((line, i) => ({ text: normalizePattern(line), loc: 'Line ' + (i + 1) }));
  const matches = [...text.matchAll(anchor.start)];
  const prefix = normalizePattern(text.slice(0, matches[0]?.index ?? text.length));
  const parts = prefix ? [{ text: prefix, loc: 'Before first reference' }] : [];
  for (const [i, match] of matches.entries()) {
    parts.push({ text: normalizePattern(text.slice(match.index, matches[i + 1]?.index ?? text.length)), loc: 'Record ' + (i + 1) });
  }
  return parts;
}
const diagnostic = (loc, message, severity = 'warning') => ({ loc, message, severity });

function readManifest(text, profile, rules) {
  const lines = manifestLines(text, rules.anchor);
  const records = [], issues = [];
  let current = null, itemCount = 0;

  const addItem = (candidate, loc) => {
    const matches = rules.item.map((rule) => matchPattern(rule, candidate)).filter(Boolean);
    if (matches.length !== 1) {
      issues.push(diagnostic(loc, matches.length ? 'More than one cargo pattern matched.' : 'No cargo pattern matched this entry.'));
      return;
    }
    if (++itemCount > MAX_ROWS) throw new Error('Split the shipment into at most ' + MAX_ROWS + ' cargo entries per import.');
    current.items.push({ values: matches[0], loc });
  };
  const startRecord = (fields, loc) => {
    current = { fields, items: [], loc };
    records.push(current);
  };
  for (const { text: line, loc } of lines) {
    if (!line) continue;
    if (line.length > 8_000) throw new Error(loc + ' exceeds the 8,000-character limit.');
    const inline = matchPattern(rules.inline, line);
    if (inline) {
      const { items, ...fields } = inline;
      startRecord(fields, loc);
      items.split(rules.split.literal).forEach((part, i) => addItem(part.trim(), loc + ' / cargo ' + (i + 1)));
      current = null;
      continue;
    }
    const start = matchPattern(rules.record, line);
    if (start) { startRecord(start, loc); continue; }
    const looksLikeStart = [rules.record, rules.inline].some((rule) => {
      const prefix = rule?.literals[0].trimEnd();
      return prefix && line.startsWith(prefix);
    });
    if (looksLikeStart) {
      current = null;
      issues.push(diagnostic(loc, 'Malformed record start. The following lines will not inherit the previous shipment.'));
      continue;
    }
    if (rules.ignore?.some((rule) => line.startsWith(rule.literal))) {
      issues.push(diagnostic(loc, 'Skipped by the profile’s prefix rule.', 'skipped'));
      continue;
    }
    if (!current) {
      issues.push(diagnostic(loc, 'No record start or inline record matched.'));
      continue;
    }
    const fields = (rules.field ?? []).map((rule) => matchPattern(rule, line)).filter(Boolean);
    if (fields.length > 1 || fields.length === 1 && Object.keys(fields[0]).some((key) => Object.hasOwn(current.fields, key))) {
      issues.push(diagnostic(loc, 'Ambiguous or repeated record field.'));
      continue;
    }
    if (fields.length === 1) { Object.assign(current.fields, fields[0]); continue; }
    const entries = rules.split ? line.split(rules.split.literal) : [line];
    entries.forEach((part, i) => addItem(part.trim(), entries.length === 1 ? loc : loc + ' / cargo ' + (i + 1)));
  }

  const required = new Set((rules.field ?? []).flatMap((rule) => rule.fields).filter((field) => field !== 'skip'));
  const rows = records.flatMap(({ fields, items, loc }) => {
    if (!items.length) issues.push(diagnostic(loc, 'Record contains no matching cargo entries.'));
    const missing = [...required].filter((field) => !Object.hasOwn(fields, field));
    if (missing.length) issues.push(diagnostic(loc, 'Missing declared record fields: ' + missing.join(', ') + '.'));
    const { dimunit, wtunit, ...values } = fields;
    const header = { __dimUnit: normLenUnit(dimunit), __weightUnit: normWtUnit(wtunit) };
    if (dimunit && !header.__dimUnit || wtunit && !header.__weightUnit) {
      issues.push(diagnostic(loc, 'Unknown record unit. Confirm or correct units before adding cargo.'));
    }
    const cargo = items.map((item) => makeRow({ ...values, ...item.values }, profile, header, item.loc));
    compareRecord(fields, cargo, profile, loc, issues);
    return cargo;
  });
  return { rows, issues };
}

function compareRecord(fields, cargo, profile, loc, issues) {
  const count = cargo.reduce((sum, row) => sum + (row.qty || 0), 0);
  if (fields.count && (!positiveInteger(fields.count) || count !== +fields.count)) {
    issues.push(diagnostic(loc, 'Declared piece count ' + fields.count + ' differs from ' + count + ' parsed pieces.'));
  }
  if (positiveInteger(fields.pallets)) {
    issues.push(diagnostic(loc, fields.pallets + ' declared pallets; ' + count + ' pieces in cargo entries.', 'note'));
  }
  if (!fields.recordWeight) return;
  const weight = measure(fields.recordWeight);
  const unit = weight?.unit ? normWtUnit(weight.unit) : normWtUnit(fields.wtunit) ?? profile.weightUnit;
  if (!Number.isFinite(weight?.number) || weight.number <= 0 || !unit) {
    issues.push(diagnostic(loc, 'Invalid declared record weight.'));
  } else if (cargo.length && cargo.every((row) => row.weight > 0 && row.qty > 0)) {
    const actual = cargo.reduce((sum, row) => sum + toCanonWeight(
      perPieceWeight(row.weight, row.qty, profile.weightBasis) * row.qty, row.weightUnit), 0);
    const expected = toCanonWeight(weight.number, unit);
    if (Math.abs(actual - expected) > Math.max(0.05, expected * 0.005)) {
      issues.push(diagnostic(loc, 'Declared record weight ' + weight.number + ' ' + unit +
        ' differs from ' + (actual / toCanonWeight(1, unit)).toFixed(2) + ' ' + unit + ' in parsed cargo.'));
    }
  } else {
    issues.push(diagnostic(loc, 'Declared record weight was not assigned to cargo. Enter missing item weights in review.'));
  }
}

export function previewIntake(profileValue, sample) {
  const { profile, rules } = validateProfile(profileValue, { named: false });
  if ((sample.text?.length ?? 0) > MAX_SAMPLE_BYTES) throw new Error('The pasted sample is too large.');
  if (sample.rows && profile.type !== 'table') throw new Error('Choose Table to use an Excel worksheet.');
  const text = sample.text?.replace(/^\uFEFF/, '') ?? '';
  const result = profile.type === 'table'
    ? { rows: flagExclusions(readTable(sample, profile, rules)), issues: [] }
    : readManifest(text, profile, rules);
  if (result.rows.length > MAX_ROWS) throw new Error('Split the shipment into at most ' + MAX_ROWS + ' rows per import.');
  const pieces = result.rows.reduce((sum, row) => sum + (!row.excluded ? row.qty || 0 : 0), 0);
  if (pieces > MAX_IMPORT_PIECES) throw new Error('Split the shipment into at most ' + MAX_IMPORT_PIECES + ' pieces per import.');
  return { ...result, pieces };
}
