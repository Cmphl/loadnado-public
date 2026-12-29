// core/xlsx-read.js — minimal, dependency-free .xlsx READER (the export side lives in xlsx.js).
// An .xlsx is a ZIP of XML parts. We locate the parts via the ZIP central directory (robust against
// streamed local headers), inflate DEFLATE entries with the browser's DecompressionStream, then pull
// the first worksheet + shared strings and flatten them to rows[][] (arrays of cell strings) — the
// same shape core/import-table.parseDelimited returns, so the importer path is unchanged downstream.

const dv = (buf) => new DataView(buf);
const td = new TextDecoder('utf-8');
const MAX_ENTRY_BYTES = 32 * 1024 * 1024;

/** Inflate a raw DEFLATE byte range (ZIP method 8) using the browser's DecompressionStream. */
async function inflateRaw(bytes) {
  const ds = new DecompressionStream('deflate-raw');
  let expanded = 0;
  const limit = new TransformStream({
    transform(chunk, controller) {
      expanded += chunk.byteLength;
      if (expanded > MAX_ENTRY_BYTES) {
        controller.error(new Error('The expanded spreadsheet is too large. Split the workbook and try again.'));
        return;
      }
      controller.enqueue(chunk);
    },
  });
  const stream = new Blob([bytes]).stream().pipeThrough(ds).pipeThrough(limit);
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** Parse the ZIP central directory → Map<name, {method, offset, compSize}>. */
function readCentralDirectory(buf) {
  const view = dv(buf), n = buf.byteLength;
  // End of Central Directory: signature 0x06054b50, scan backwards (comment is usually empty).
  let eocd = -1;
  for (let i = n - 22; i >= 0 && i >= n - 22 - 65536; i--) {
    if (view.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('not a valid .xlsx (no ZIP end record)');
  const count = view.getUint16(eocd + 10, true);
  let p = view.getUint32(eocd + 16, true); // central directory offset
  const entries = new Map();
  for (let i = 0; i < count; i++) {
    if (view.getUint32(p, true) !== 0x02014b50) break; // central file header signature
    const method = view.getUint16(p + 10, true);
    const compSize = view.getUint32(p + 20, true);
    const nameLen = view.getUint16(p + 28, true);
    const extraLen = view.getUint16(p + 30, true);
    const commentLen = view.getUint16(p + 32, true);
    const localOffset = view.getUint32(p + 42, true);
    const name = td.decode(new Uint8Array(buf, p + 46, nameLen));
    entries.set(name, { method, compSize, localOffset });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

/** Extract one named entry's bytes (handles stored + deflate). */
async function readEntry(buf, entry) {
  const view = dv(buf);
  // Local file header: name/extra lengths live here (the real data start), sizes we trust from central dir.
  const lo = entry.localOffset;
  if (view.getUint32(lo, true) !== 0x04034b50) throw new Error('corrupt .xlsx (bad local header)');
  const nameLen = view.getUint16(lo + 26, true);
  const extraLen = view.getUint16(lo + 28, true);
  const dataStart = lo + 30 + nameLen + extraLen;
  if (entry.compSize > MAX_ENTRY_BYTES) throw new Error('The spreadsheet entry is too large.');
  const raw = new Uint8Array(buf, dataStart, entry.compSize);
  if (entry.method === 0) return raw.slice();          // stored
  if (entry.method === 8) return inflateRaw(raw);      // deflate
  throw new Error(`unsupported .xlsx compression (method ${entry.method})`);
}

const xmlText = async (buf, entry) => (entry ? td.decode(await readEntry(buf, entry)) : '');
const unescapeXml = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, d) => String.fromCharCode(+d)).replace(/&amp;/g, '&');

/** Shared strings table: one entry per <si>, concatenating its <t> runs. */
function parseSharedStrings(xml) {
  const out = [];
  if (!xml) return out;
  for (const si of xml.match(/<si\b[\s\S]*?<\/si>/g) || []) {
    let s = '';
    for (const m of si.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)) s += m[1];
    out.push(unescapeXml(s));
  }
  return out;
}

/** Column letters (e.g. "AB") → 0-based index. */
function colIndex(ref) {
  const letters = (ref.match(/^[A-Z]+/) || ['A'])[0];
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

/** Worksheet XML → rows[][] of cell strings (dense; blanks filled to the widest row). */
function parseSheet(xml, shared, { physicalRows = false, maxRows = Infinity, maxColumns = Infinity }) {
  const rows = [];
  for (const row of xml.matchAll(/<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g)) {
    const cells = [];
    const position = physicalRows ? Number(/\br="(\d+)"/.exec(row[1])?.[1] ?? rows.length + 1) : rows.length + 1;
    if (position < 1 || position > maxRows) throw new Error('The worksheet exceeds the row limit.');
    for (const c of (row[2] ?? '').matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const attrs = c[1] || '';
      const inner = c[2] || '';
      const ref = (attrs.match(/r="([^"]+)"/) || [])[1];
      const type = (attrs.match(/t="([^"]+)"/) || [])[1];
      const idx = ref ? colIndex(ref) : cells.length;
      if (idx < 0 || idx >= maxColumns) throw new Error('The worksheet exceeds the column limit.');
      let val = '';
      if (type === 's') { // shared string
        const v = (inner.match(/<v>([\s\S]*?)<\/v>/) || [])[1];
        val = v != null ? (shared[+v] ?? '') : '';
      } else if (type === 'inlineStr') {
        val = unescapeXml((inner.match(/<t\b[^>]*>([\s\S]*?)<\/t>/) || [])[1] || '');
      } else { // number / boolean / date-as-number
        const v = (inner.match(/<v>([\s\S]*?)<\/v>/) || [])[1];
        val = v != null ? unescapeXml(v) : '';
      }
      cells[idx] = val;
    }
    for (let i = 0; i < cells.length; i++) if (cells[i] == null) cells[i] = '';
    while (rows.length < position - 1) rows.push([]);
    rows[position - 1] = cells;
  }
  const width = rows.reduce((m, r) => Math.max(m, r.length), 0);
  return rows.map((r) => { while (r.length < width) r.push(''); return r; });
}

/** Read the first worksheet of an .xlsx ArrayBuffer → rows[][] (array of arrays of strings). */
export async function readXlsx(arrayBuffer, limits = {}) {
  const buf = arrayBuffer;
  const entries = readCentralDirectory(buf);
  // Pick the first worksheet part (sheet1.xml if present, else the lowest-numbered one).
  const sheetNames = [...entries.keys()].filter((k) => /^xl\/worksheets\/sheet\d+\.xml$/.test(k))
    .sort((a, b) => (+(a.match(/(\d+)/)[1]) - +(b.match(/(\d+)/)[1])));
  if (!sheetNames.length) throw new Error('no worksheet found in the .xlsx');
  const shared = parseSharedStrings(await xmlText(buf, entries.get('xl/sharedStrings.xml')));
  const sheetXml = await xmlText(buf, entries.get(sheetNames[0]));
  return parseSheet(sheetXml, shared, limits);
}

/** rows[][] → a TSV string (for handing a spreadsheet to the AI as text). */
export function rowsToTsv(rows) {
  return rows.map((r) => r.map((c) => String(c ?? '').replace(/[\t\r\n]/g, ' ')).join('\t')).join('\n');
}

/** True if a filename/type looks like an .xlsx workbook. */
export const isXlsxFile = (file) =>
  /\.xlsx$/i.test(file?.name || '') || /spreadsheetml\.sheet/.test(file?.type || '');
