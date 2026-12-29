// The text and tag editors use the same declarative format. No code or user regex is evaluated.
export const PROFILE_VERSION = 1;
export const MAX_PROFILE_BYTES = 32_768;
export const MAX_SAMPLE_BYTES = 4_000_000;
export const MAX_IMPORT_PIECES = 5_000;

export const FIELDS = {
  qty: 'Quantity', description: 'Description', dims: 'Dimensions', l: 'Length', w: 'Width', h: 'Height',
  weight: 'Weight', group: 'Group', subgroup: 'Sub-group', kind: 'Cargo type',
  dimunit: 'Dimension unit', wtunit: 'Weight unit', stack: 'Stack rating',
  count: 'Declared piece count', pallets: 'Declared pallet count', recordWeight: 'Declared record weight',
  skip: 'Ignore value', items: 'Inline cargo list',
};
const RECORD_FIELDS = ['group', 'subgroup', 'dimunit', 'wtunit', 'count', 'pallets', 'recordWeight', 'skip'];
const ITEM_FIELDS = Object.keys(FIELDS).filter((field) => !['count', 'pallets', 'recordWeight', 'items'].includes(field));
export const fieldOptions = (rule) => {
  if (rule === 'record' || rule === 'field') return RECORD_FIELDS;
  if (rule === 'inline') return [...RECORD_FIELDS, 'items'];
  if (rule === 'anchor') return ['group', 'subgroup'];
  return ITEM_FIELDS;
};
export const MANIFEST_RULES = {
  record: 'Start record', field: 'Record field', item: 'Cargo entry', ignore: 'Skip prefix',
  inline: 'Record with inline cargo', split: 'Cargo separator', anchor: 'Record reference mask',
};

export function blankProfile(type = 'table') {
  return {
    version: PROFILE_VERSION, name: '', type, format: '', by: 'header', row: 1, width: 0,
    delimiter: 'auto', dimUnit: 'cm', weightUnit: 'kg', weightBasis: 'perPiece', defaultQty: false,
  };
}

export const normalizeHeading = (value) => String(value ?? '').trim().replace(/\s+/g, ' ').toLowerCase();

export function columnIndex(label) {
  return [...label].reduce((index, letter) => index * 26 + letter.charCodeAt(0) - 64, 0) - 1;
}

export function columnLabel(index) {
  let label = '';
  for (let number = index + 1; number > 0; number = Math.floor((number - 1) / 26)) {
    label = String.fromCharCode(65 + (number - 1) % 26) + label;
  }
  return label;
}

export function readDefinition(type, by, source) {
  if (typeof source !== 'string' || source.length > 12_000) throw new Error('The format is too large.');
  const lines = source.split(/\r?\n/);
  if (lines.length > 180) throw new Error('Use at most 180 format lines.');
  return lines.flatMap((line, i) => {
    if (!line.trim()) return [];
    try {
      if (type === 'manifest') {
        const match = /^(\w+)\s+("(?:[^"\\]|\\.)*")\s*$/.exec(line.trim());
        if (!match || !Object.hasOwn(MANIFEST_RULES, match[1])) throw new Error('Enter a rule followed by a quoted pattern.');
        return [{ rule: match[1], value: JSON.parse(match[2]), line: i + 1 }];
      }
      const match = /^("(?:[^"\\]|\\.)*"|[A-Z]{1,2})\s*=\s*\{(\w+)\}$/.exec(line.trim());
      if (!match || (by === 'position') === match[1].startsWith('"')) {
        throw new Error(by === 'position' ? 'Use a column letter, like A = {qty}.' : 'Use a quoted heading, like "Units" = {qty}.');
      }
      const sourceKey = by === 'position' ? match[1] : JSON.parse(match[1]);
      return [{ source: sourceKey, field: match[2], line: i + 1 }];
    } catch (error) {
      throw new Error('Format line ' + (i + 1) + ': ' + error.message);
    }
  });
}

export function writeDefinition(type, by, entries) {
  return entries.map((entry) => {
    if (type === 'manifest') return entry.rule + ' ' + JSON.stringify(entry.value);
    const source = by === 'position' ? entry.source : JSON.stringify(entry.source);
    return source + ' = {' + entry.field + '}';
  }).join('\n');
}

export const hasDimensions = (fields) => fields.includes('dims') || ['l', 'w', 'h'].every((field) => fields.includes(field));

function compileTable(profile, entries) {
  const sources = new Set(), fields = new Set();
  for (const { source, field, line } of entries) {
    const key = normalizeHeading(source);
    if (!key || key.length > 200 || sources.has(key)) throw new Error('Format line ' + line + ': enter a unique source column.');
    if (!ITEM_FIELDS.includes(field) || field === 'skip' || fields.has(field)) {
      throw new Error('Format line ' + line + ': choose a supported field only once.');
    }
    if (profile.by === 'position' && columnIndex(source) >= profile.width) {
      throw new Error('Format line ' + line + ': column ' + source + ' exceeds the expected width.');
    }
    sources.add(key); fields.add(field);
  }
  if (!hasDimensions([...fields])) throw new Error('Map Dimensions or all three of Length, Width, and Height.');
  if (fields.has('dims') && ['l', 'w', 'h'].some((field) => fields.has(field))) {
    throw new Error('Use combined dimensions or separate columns, not both.');
  }
  return entries;
}

export const normalizePattern = (text) => text.trim().replace(/\s+/g, ' ');
const escapeRegex = (text) => text.replace(/[.*+?^{}$()|[\]\\]/g, '\\$&');
const maskChar = { '9': '[0-9]', A: '[A-Za-z]', X: '[A-Za-z0-9]' };
const digitMask = (text) => [...text].map((char) => maskChar[char] ?? escapeRegex(char)).join('');

function compilePattern(rule, text) {
  const pattern = normalizePattern(text);
  if (rule === 'ignore' || rule === 'split') {
    if (!pattern || /[{}]/.test(pattern)) throw new Error('Enter a literal ' + (rule === 'ignore' ? 'prefix.' : 'separator.'));
    return { literal: pattern };
  }
  const literals = [], fields = [], masks = [];
  let cursor = 0;
  for (const token of pattern.matchAll(/\{([A-Za-z]\w*)(?::([9AX./-]{2,30}))?\}/g)) {
    const [, field, mask] = token;
    if (!fieldOptions(rule).includes(field) || (field !== 'skip' && fields.includes(field))) {
      throw new Error('Unknown or repeated field {' + field + '} for this rule.');
    }
    literals.push(pattern.slice(cursor, token.index));
    fields.push(field); masks.push(mask);
    cursor = token.index + token[0].length;
  }
  literals.push(pattern.slice(cursor));
  if (!fields.length || literals.some((part) => /[{}]/.test(part)) || literals.slice(1, -1).includes('')) {
    throw new Error('Use field tags separated by literal text.');
  }
  if (fields.length > 16) throw new Error('Use at most 16 field tags per pattern.');
  if (rule === 'anchor') {
    if (fields.length !== 1 || !masks[0] || !/[./-]/.test(masks[0]) && !literals.some(Boolean)) {
      throw new Error('Anchors need one masked reference with a separator or fixed prefix, e.g. "REF-{group:99999}".');
    }
    return { start: new RegExp('(?<![A-Za-z0-9])' + escapeRegex(literals[0]) + digitMask(masks[0]) +
      escapeRegex(literals[1]) + '(?![A-Za-z0-9])', 'g') };
  }
  if (rule === 'item' && !hasDimensions(fields)) throw new Error('A cargo entry needs dimensions.');
  if (rule === 'item' && fields.includes('dims') && ['l', 'w', 'h'].some((field) => fields.includes(field))) {
    throw new Error('Use combined dimensions or separate fields, not both.');
  }
  if (rule === 'inline' && (fields.at(-1) !== 'items' || literals.at(-1))) {
    throw new Error('An inline rule must end with {items}.');
  }
  return { literals, fields, masks: masks.map((mask) => mask ? new RegExp('^' + digitMask(mask) + '$') : null) };
}

function compileManifest(entries) {
  const compiled = {};
  for (const { rule, value, line } of entries) {
    try {
      if (value.length > 600 || /[\r\n]/.test(value)) throw new Error('Use a single pattern up to 600 characters.');
      if (!['field', 'item', 'ignore'].includes(rule) && compiled[rule]) throw new Error('Use this rule only once.');
      if (rule === 'field' || rule === 'item' || rule === 'ignore') (compiled[rule] ??= []).push(compilePattern(rule, value));
      else compiled[rule] = compilePattern(rule, value);
    } catch (error) {
      throw new Error('Format line ' + line + ': ' + error.message);
    }
  }
  if (!compiled.item?.length || !compiled.record && !compiled.inline) {
    throw new Error('Add a start-record or inline-record rule and a cargo-entry rule.');
  }
  if (compiled.anchor && !compiled.inline) throw new Error('A record reference mask requires an inline-record rule.');
  if (compiled.anchor && (compiled.record || compiled.field?.length || compiled.ignore?.length)) {
    throw new Error('A record reference mask reads inline records only. Remove start-record, record-field, and skip rules.');
  }
  if (compiled.inline && !compiled.split) throw new Error('Add a cargo separator for the inline record.');
  return compiled;
}

export function validateProfile(value, { named = true } = {}) {
  const validObject = value && typeof value === 'object' && !Array.isArray(value);
  if (!validObject || value.version !== PROFILE_VERSION) throw new Error('Unsupported intake profile version.');
  const keys = Object.keys(blankProfile());
  if (Object.keys(value).length !== keys.length || !keys.every((key) => Object.hasOwn(value, key))) {
    throw new Error('The file does not contain a Loadnado intake profile.');
  }
  if (typeof value.name !== 'string' || value.name.length > 80 || named && !value.name.trim()) throw new Error('Enter a profile name (up to 80 characters).');
  if (!['table', 'manifest'].includes(value.type) || !['header', 'position'].includes(value.by) ||
    !['auto', ',', '\t', ';'].includes(value.delimiter) || !['cm', 'in', 'mm', 'm'].includes(value.dimUnit) ||
    !['kg', 'lb'].includes(value.weightUnit) || !['perPiece', 'total'].includes(value.weightBasis) ||
    typeof value.defaultQty !== 'boolean' || !Number.isInteger(value.row) || value.row < 1 || value.row > 1000 ||
    !Number.isInteger(value.width) || value.width < 0 || value.width > 200) {
    throw new Error('Check the source row, column count, and units.');
  }
  const entries = readDefinition(value.type, value.by, value.format);
  const rules = value.type === 'table' ? compileTable(value, entries) : compileManifest(entries);
  const profile = { ...value, name: value.name.trim(), format: writeDefinition(value.type, value.by, entries) };
  return { profile, rules };
}
