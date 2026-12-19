// core/xlsx.js — a tiny, dependency-free STYLED .xlsx writer. Builds the OOXML SpreadsheetML parts
// and packs them into a store-only (uncompressed) ZIP with real CRC-32s, so the result opens in
// Excel/LibreOffice/Sheets with borders, fills, colours, column widths and fit-to-one-page print.
// Pure logic: takes plain data, returns bytes.
//
//   buildXlsx([{ name, rows, cols?, merges?, fit?, landscape?, freeze? }]) -> Uint8Array
//   rows: Array<Array<cell>>   cell = string | number | { v, bold?, fill?, color?, align?, border?, wrap?, fmt? }
//     fill/color = 'RRGGBB' hex (cell fill / font colour); border:true draws a thin box;
//     align = 'left'|'center'|'right'; fmt = a number format like '#,##0' or '0.0'.
//   cols: [{ width }]   per-column widths (Excel units); merges: ['A1:H1']; fit:true = print on one
//   page wide; landscape:true; freeze: N = freeze the first N header rows.

const enc = new TextEncoder();

// --- CRC-32 (zip) ---
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

const xmlEsc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]));
const colName = (n) => { let s = ''; n++; while (n > 0) { const r = (n - 1) % 26; s = String.fromCharCode(65 + r) + s; n = Math.floor((n - 1) / 26); } return s; };
const hex6 = (h) => 'FF' + String(h || '').replace('#', '').padStart(6, '0').slice(-6).toUpperCase();

/**
 * Style registry: dedupes fonts / fills / borders / number-formats and the cellXfs that combine them,
 * so styles.xml carries exactly what the sheets reference. Excel needs fill 0 (none) + fill 1 (gray125)
 * to exist, and xf 0 to be the default, so those slots are pre-seeded.
 */
class Styles {
  constructor() {
    this.fonts = ['<font><sz val="11"/><name val="Calibri"/></font>'];
    this.fills = ['<fill><patternFill patternType="none"/></fill>', '<fill><patternFill patternType="gray125"/></fill>'];
    this.borders = ['<border><left/><right/><top/><bottom/><diagonal/></border>'];
    const thin = 'thin"><color rgb="FFBFC7D1"/></';
    this.borders.push(`<border><left style="${thin}left><right style="${thin}right><top style="${thin}top><bottom style="${thin}bottom><diagonal/></border>`);
    this.numFmts = new Map(); this.nextFmtId = 164;
    this.xfs = ['<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>'];
    this._font = new Map(); this._fill = new Map(); this._xf = new Map();
  }
  fontId({ bold, color }) {
    const key = `${bold ? 1 : 0}|${color || ''}`;
    if (this._font.has(key)) return this._font.get(key);
    const parts = ['<sz val="11"/><name val="Calibri"/>'];
    if (bold) parts.unshift('<b/>');
    if (color) parts.push(`<color rgb="${hex6(color)}"/>`);
    this.fonts.push(`<font>${parts.join('')}</font>`);
    const id = this.fonts.length - 1; this._font.set(key, id); return id;
  }
  fillId(color) {
    if (!color) return 0;
    if (this._fill.has(color)) return this._fill.get(color);
    this.fills.push(`<fill><patternFill patternType="solid"><fgColor rgb="${hex6(color)}"/><bgColor indexed="64"/></patternFill></fill>`);
    const id = this.fills.length - 1; this._fill.set(color, id); return id;
  }
  fmtId(fmt) {
    if (!fmt) return 0;
    if (this.numFmts.has(fmt)) return this.numFmts.get(fmt);
    const id = this.nextFmtId++; this.numFmts.set(fmt, id); return id;
  }
  xfId(st) {
    if (!st) return 0;
    const fontId = this.fontId(st), fillId = this.fillId(st.fill), borderId = st.border ? 1 : 0, numFmtId = this.fmtId(st.fmt);
    const key = `${fontId}|${fillId}|${borderId}|${numFmtId}|${st.align || ''}|${st.wrap ? 1 : 0}`;
    if (this._xf.has(key)) return this._xf.get(key);
    const applyAlign = st.align || st.wrap;
    const align = applyAlign ? `<alignment${st.align ? ` horizontal="${st.align}"` : ''}${st.wrap ? ' wrapText="1"' : ''} vertical="center"/>` : '';
    this.xfs.push(`<xf numFmtId="${numFmtId}" fontId="${fontId}" fillId="${fillId}" borderId="${borderId}" xfId="0"${applyAlign ? ' applyAlignment="1"' : ''}${numFmtId ? ' applyNumberFormat="1"' : ''}${fillId ? ' applyFill="1"' : ''}${st.border ? ' applyBorder="1"' : ''}${fontId ? ' applyFont="1"' : ''}>${align}</xf>`);
    const id = this.xfs.length - 1; this._xf.set(key, id); return id;
  }
  xml() {
    const nf = [...this.numFmts.entries()].map(([code, id]) => `<numFmt numFmtId="${id}" formatCode="${xmlEsc(code)}"/>`).join('');
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`
      + `<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">`
      + (nf ? `<numFmts count="${this.numFmts.size}">${nf}</numFmts>` : '')
      + `<fonts count="${this.fonts.length}">${this.fonts.join('')}</fonts>`
      + `<fills count="${this.fills.length}">${this.fills.join('')}</fills>`
      + `<borders count="${this.borders.length}">${this.borders.join('')}</borders>`
      + `<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>`
      + `<cellXfs count="${this.xfs.length}">${this.xfs.join('')}</cellXfs>`
      + `<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>`
      + `</styleSheet>`;
  }
}

function cellXml(ref, cell, styles) {
  const isObj = cell && typeof cell === 'object';
  const v = isObj ? cell.v : cell;
  const st = isObj ? cell : null;
  const s = st ? styles.xfId(st) : 0;
  const sAttr = s ? ` s="${s}"` : '';
  if (typeof v === 'number' && Number.isFinite(v)) return `<c r="${ref}"${sAttr}><v>${v}</v></c>`;
  const text = v == null ? '' : String(v);
  if (text === '') return `<c r="${ref}"${sAttr}/>`;
  return `<c r="${ref}"${sAttr} t="inlineStr"><is><t xml:space="preserve">${xmlEsc(text)}</t></is></c>`;
}

function sheetXml(sheet, styles) {
  const rows = sheet.rows || [];
  let body = '';
  rows.forEach((row, ri) => {
    const cells = row.map((cell, ci) => cellXml(colName(ci) + (ri + 1), cell, styles)).join('');
    body += `<row r="${ri + 1}">${cells}</row>`;
  });
  const colsXml = (sheet.cols && sheet.cols.length)
    ? `<cols>${sheet.cols.map((c, i) => `<col min="${i + 1}" max="${i + 1}" width="${(c.width || 12).toFixed(2)}" customWidth="1"/>`).join('')}</cols>` : '';
  const freeze = sheet.freeze ? `<sheetViews><sheetView workbookViewId="0"><pane ySplit="${sheet.freeze}" topLeftCell="A${sheet.freeze + 1}" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>` : '';
  const merges = (sheet.merges && sheet.merges.length) ? `<mergeCells count="${sheet.merges.length}">${sheet.merges.map((m) => `<mergeCell ref="${m}"/>`).join('')}</mergeCells>` : '';
  const sheetPr = sheet.fit ? `<sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>` : '';
  const pageSetup = `<pageSetup orientation="${sheet.landscape ? 'landscape' : 'portrait'}"${sheet.fit ? ' fitToWidth="1" fitToHeight="1"' : ''}/>`;
  const margins = `<pageMargins left="0.4" right="0.4" top="0.5" bottom="0.5" header="0.3" footer="0.3"/>`;
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`
    + `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">`
    + sheetPr + freeze + colsXml + `<sheetData>${body}</sheetData>` + merges + margins + pageSetup
    + `</worksheet>`;
}

/** Excel sheet-name rules: <=31 chars, none of []*?/\:, unique. */
function safeSheetNames(names) {
  const used = new Set(); const out = [];
  for (let raw of names) {
    let n = String(raw || 'Sheet').replace(/[\[\]\*\?\/\\:]/g, ' ').slice(0, 31).trim() || 'Sheet';
    let base = n, i = 2;
    while (used.has(n.toLowerCase())) { const suf = ' ' + i++; n = base.slice(0, 31 - suf.length) + suf; }
    used.add(n.toLowerCase()); out.push(n);
  }
  return out;
}

// --- ZIP (store method, no compression) ---
function zip(files) {
  const chunks = []; const central = []; let offset = 0;
  const u16 = (n) => [n & 0xff, (n >>> 8) & 0xff];
  const u32 = (n) => [n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff, (n >>> 24) & 0xff];
  for (const f of files) {
    const nameBytes = enc.encode(f.name);
    const data = f.data;
    const crc = crc32(data);
    const local = [...u32(0x04034b50), ...u16(20), ...u16(0), ...u16(0), ...u16(0), ...u16(0),
      ...u32(crc), ...u32(data.length), ...u32(data.length), ...u16(nameBytes.length), ...u16(0)];
    chunks.push(new Uint8Array(local), nameBytes, data);
    const cen = [...u32(0x02014b50), ...u16(20), ...u16(20), ...u16(0), ...u16(0), ...u16(0), ...u16(0),
      ...u32(crc), ...u32(data.length), ...u32(data.length), ...u16(nameBytes.length), ...u16(0), ...u16(0),
      ...u16(0), ...u16(0), ...u32(0), ...u32(offset)];
    central.push(new Uint8Array(cen), nameBytes);
    offset += local.length + nameBytes.length + data.length;
  }
  const cdStart = offset;
  let cdSize = 0; for (const c of central) cdSize += c.length;
  const end = [...u32(0x06054b50), ...u16(0), ...u16(0), ...u16(files.length), ...u16(files.length),
    ...u32(cdSize), ...u32(cdStart), ...u16(0)];
  const all = [...chunks, ...central, new Uint8Array(end)];
  let total = 0; for (const a of all) total += a.length;
  const out = new Uint8Array(total); let pos = 0;
  for (const a of all) { out.set(a, pos); pos += a.length; }
  return out;
}

/** @param {Array<{name:string, rows:Array<Array<any>>, cols?, merges?, fit?, landscape?, freeze?}>} sheets @returns {Uint8Array} */
export function buildXlsx(sheets) {
  const names = safeSheetNames(sheets.map((s) => s.name));
  const styles = new Styles();
  const sheetXmls = sheets.map((s) => sheetXml(s, styles)); // registers styles as a side effect
  const files = [];
  const add = (name, str) => files.push({ name, data: enc.encode(str) });

  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`
    + `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">`
    + `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>`
    + `<Default Extension="xml" ContentType="application/xml"/>`
    + `<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>`
    + `<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>`
    + sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')
    + `</Types>`;
  add('[Content_Types].xml', contentTypes);
  add('_rels/.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`
    + `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">`
    + `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`);

  const sheetTags = names.map((n, i) => `<sheet name="${xmlEsc(n)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('');
  add('xl/workbook.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`
    + `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">`
    + `<sheets>${sheetTags}</sheets></workbook>`);

  const rels = sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')
    + `<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>`;
  add('xl/_rels/workbook.xml.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`
    + `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rels}</Relationships>`);
  add('xl/styles.xml', styles.xml());
  sheetXmls.forEach((xml, i) => add(`xl/worksheets/sheet${i + 1}.xml`, xml));

  return zip(files);
}
