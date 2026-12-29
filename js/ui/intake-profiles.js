import { INTAKE_PROFILES_BETA, isBetaOn, onBeta } from './beta.js';
import { readXlsx, isXlsxFile } from '../core/xlsx-read.js';
import { blankProfile, columnLabel, fieldOptions, FIELDS, MANIFEST_RULES, MAX_PROFILE_BYTES,
  MAX_SAMPLE_BYTES, normalizeHeading, readDefinition, validateProfile, writeDefinition } from '../core/intake-format.js';
import { perPieceWeight, previewIntake, sourceTable } from '../core/intake-profiles.js';

const STORAGE = 'loadnado.intakeProfiles.v1';
const MAX_PROFILES = 40;
const STARTERS = {
  table: { format: '"Units" = {qty}\n"Item" = {description}\n"Size" = {dims}\n"Line kg" = {weight}\n"Batch" = {group}',
    sample: 'Units,Item,Size,Line kg,Batch\n4,Display cases,100x80x90,200,Demo A\n2,Rack kits,120x100x110,150,Demo B' },
  manifest: { format: 'record "Shipment: {group}"\nfield "Consignment: {subgroup}"\nitem "Cargo: {qty} x {dims} | {weight} | {description}"',
    sample: 'Shipment: North Pier\nConsignment: NP-042\nCargo: 4 x 100x80x90 | 200 | Display cases\nCargo: 2 x 120x100x110 | 150 | Rack kits' },
};
const esc = (value) => String(value ?? '').replace(/[&<>"]/g, (char) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;',
})[char]);
const btn = (cls, text) => '<button type="button" class="' + cls + '">' + text + '</button>';
const option = (value, label) => '<option value="' + esc(value) + '">' + esc(label) + '</option>';
const fieldMenu = (rule = 'table') => fieldOptions(rule).filter((field) => field !== 'skip' || rule !== 'table')
  .map((field) => option(field, FIELDS[field])).join('');

const DIALOG = `
  <div class="ip-heading">
    <h2>Import profiles</h2>
    <button type="button" class="ip-close" aria-label="Close" title="Close">×</button>
  </div>
  <div class="ip-body">
    <div class="ip-toolbar">
      <label>Saved profile<select class="ip-library"></select></label>
      <button type="button" class="ip-new">+ New profile</button>
      <button type="button" class="ip-import">Import profile file</button>
      <input class="ip-json" type="file" accept=".json,application/json" hidden>
      <details class="ip-actions">
        <summary>Manage</summary>
        <div>
          <button type="button" class="ip-export">Export profile</button>
          <button type="button" class="ip-duplicate">Duplicate</button>
          <button type="button" class="ip-delete">Delete saved profile</button>
        </div>
      </details>
    </div>
    <div class="ip-identity">
      <label>Profile name<input class="ip-name" maxlength="80" placeholder="e.g. Weekly packing list"></label>
      <label>Format type<select class="ip-type"><option value="table">Table</option><option value="manifest">Text manifest</option></select></label>
      <button type="button" class="ip-example">Try an example</button>
    </div>
    <div class="ip-layout">
      <section class="ip-source">
        <div class="ip-section-head">
          <h3>Source sample</h3>
          <button type="button" class="ip-open">Open sample file</button>
          <input class="ip-file" type="file" accept=".csv,.tsv,.txt,.xlsx" hidden>
        </div>
        <span class="ip-file-name"></span>
        <textarea aria-label="Source sample" class="ip-sample" rows="7" spellcheck="false"></textarea>
        <p>Samples stay in this browser and aren’t saved in the profile.</p>
        <div class="ip-table-config">
          <label>Match columns<select class="ip-by"><option value="header">By header</option><option value="position">By position</option></select></label>
          <label class="ip-row-label"><span>Header row</span><input class="ip-row" type="number" min="1" max="1000"></label>
          <label class="ip-width-label">Expected columns<input class="ip-width" type="number" min="1" max="200"></label>
          <label>Delimiter<select class="ip-delimiter"><option value="auto">Auto</option><option value=",">Comma</option><option value="tab">Tab</option><option value=";">Semicolon</option></select></label>
        </div>
        <div class="ip-defaults">
          <h3>Import defaults</h3>
          <label>Dimensions<select class="ip-dim"><option>cm</option><option>in</option><option>mm</option><option>m</option></select></label>
          <label>Weight<select class="ip-weight"><option>kg</option><option>lb</option></select></label>
          <label class="ip-basis-label">Source weight<select class="ip-basis"><option value="perPiece">Per piece</option><option value="total">Total per cargo line</option></select></label>
          <label class="ip-checkbox"><input type="checkbox" class="ip-qty">Use 1 when quantity is unmapped</label>
        </div>
      </section>
      <section>
        <div class="ip-section-head">
          <h3>Format rules</h3>
          <div class="ip-switch" role="group" aria-label="Format editor">
            <button type="button" class="ip-tags" aria-pressed="true">Tags</button>
            <button type="button" class="ip-text" aria-pressed="false">Text</button>
          </div>
        </div>
        <div class="ip-builder"></div>
        <div class="ip-format-label" hidden>
          <textarea aria-label="Format definition" class="ip-format" rows="9" spellcheck="false"></textarea>
          <div class="ip-controls">
            <label>Insert field<select class="ip-insert-menu"></select></label>
            <button type="button" class="ip-insert">Insert</button>
          </div>
        </div>
        <p class="ip-hint"></p>
      </section>
    </div>
    <section class="ip-preview" tabindex="-1">
      <h3>Preview</h3><p class="ip-status" role="status"></p><div class="ip-results"></div>
    </section>
  </div>
  <footer>
    <button type="button" class="ip-jump">Preview ↓</button>
    <span class="ip-message" role="status"></span>
    <button type="button" class="ip-save">Save profile</button>
    <button type="button" class="ip-review">Review cargo →</button>
  </footer>`;

function loadProfiles() {
  try {
    const profiles = JSON.parse(localStorage.getItem(STORAGE) ?? '[]');
    return Array.isArray(profiles) ? profiles.slice(0, MAX_PROFILES).flatMap((entry) => {
      try { return [validateProfile(entry).profile]; } catch { return []; }
    }) : [];
  } catch { return []; }
}

export function mountIntakeProfiles(button, { pasteProfile, pastedText, openReview, closeReview }) {
  const dialog = document.createElement('dialog');
  dialog.className = 'ip-dialog';
  dialog.setAttribute('aria-label', 'Import profiles');
  dialog.innerHTML = DIALOG;
  document.body.append(dialog);
  const q = (selector) => dialog.querySelector(selector);
  const value = (selector) => q(selector).value;
  const message = (text) => { q('.ip-message').textContent = text; };
  const click = (selector, fn) => q(selector).addEventListener('click', fn);
  const sampleText = q('.ip-sample'), formatText = q('.ip-format'), builder = q('.ip-builder');
  const pasteKey = STORAGE + '.paste';
  let profiles = loadProfiles(), selected = -1;
  let pasteIndex = '';
  try { pasteIndex = localStorage.getItem(pasteKey) || ''; } catch {}
  let type = 'table', by = 'header', editor = 'tags', entries = [], sheet = null;
  let tag = '', target = null, timer, fileRequest = 0;

  function refreshEnabled() {
    const enabled = isBetaOn(INTAKE_PROFILES_BETA);
    button.hidden = !enabled;
    refreshPasteProfiles();
    if (!enabled) {
      if (dialog.open) dialog.close();
      closeReview();
    }
  }
  onBeta(({ id }) => { if (id === INTAKE_PROFILES_BETA) refreshEnabled(); });
  refreshEnabled();

  function refreshPasteProfiles() {
    pasteProfile.closest('label').hidden = !isBetaOn(INTAKE_PROFILES_BETA) || !profiles.length;
    pasteProfile.innerHTML = option('', 'Standard') + profiles.map((profile, i) => option(i, profile.name)).join('');
    pasteProfile.value = pasteIndex;
    if (pasteProfile.selectedIndex < 0) pasteProfile.value = '';
  }

  function selectPasteProfile(value) {
    pasteIndex = value;
    try { localStorage.setItem(pasteKey, value); } catch {}
  }
  pasteProfile.addEventListener('change', () => selectPasteProfile(pasteProfile.value));

  function refreshLibrary() {
    refreshPasteProfiles();
    const list = q('.ip-library');
    list.innerHTML = option('-1', 'Unsaved profile') + profiles.map((profile, index) => option(index, profile.name)).join('');
    list.value = String(selected);
    q('.ip-delete').disabled = selected < 0;
    q('.ip-duplicate').disabled = selected < 0;
  }

  function setProfile(profile) {
    type = profile.type;
    by = profile.by;
    for (const [selector, setting] of Object.entries({
      '.ip-name': profile.name, '.ip-type': type, '.ip-by': by, '.ip-row': profile.row,
      '.ip-width': profile.width || '', '.ip-delimiter': profile.delimiter === '\t' ? 'tab' : profile.delimiter,
      '.ip-dim': profile.dimUnit, '.ip-weight': profile.weightUnit, '.ip-basis': profile.weightBasis,
    })) q(selector).value = setting;
    q('.ip-qty').checked = profile.defaultQty;
    entries = readDefinition(type, by, profile.format);
    formatText.value = profile.format;
    target = null;
    tag = '';
    refreshLibrary();
    renderEditor();
    refreshPreview();
  }

  function draft() {
    return {
      ...blankProfile(type), name: value('.ip-name'), by, row: Number(value('.ip-row')), width: Number(value('.ip-width')),
      delimiter: value('.ip-delimiter') === 'tab' ? '\t' : value('.ip-delimiter'),
      dimUnit: value('.ip-dim'), weightUnit: value('.ip-weight'), weightBasis: value('.ip-basis'),
      defaultQty: q('.ip-qty').checked,
      format: editor === 'text' ? formatText.value : writeDefinition(type, by, entries),
    };
  }

  const sample = () => sheet ? { rows: sheet } : { text: sampleText.value };
  const hasSample = () => !!(sheet?.length || sampleText.value.trim());

  function renderEditor() {
    const isTable = type === 'table';
    const showTags = editor === 'tags';
    q('.ip-table-config').hidden = !isTable;
    q('.ip-width-label').hidden = by !== 'position';
    q('.ip-row-label span').textContent = by === 'position' ? 'First data row' : 'Header row';
    q('.ip-format-label').hidden = showTags;
    builder.hidden = !showTags;
    sampleText.placeholder = isTable ? 'Paste table headings or spreadsheet rows here…' : 'Paste a text manifest here…';
    formatText.placeholder = isTable ? (by === 'header' ? '"Units" = {qty}' : 'A = {qty}') : 'record "Shipment: {group}"';
    q('.ip-tags').setAttribute('aria-pressed', showTags);
    q('.ip-text').setAttribute('aria-pressed', !showTags);
    q('.ip-insert-menu').innerHTML = isTable ? fieldMenu() : Object.keys(FIELDS).map((field) => option(field, FIELDS[field])).join('');
    q('.ip-hint').textContent = isTable
      ? showTags ? 'Drag a field onto a source column, or select it from the column’s menu.'
        : 'One mapping per line, such as "Units" = {qty} or A = {qty} in By position mode.'
      : showTags ? 'Choose a rule and type its fixed labels and separators. Drag or insert field tags into the pattern.'
        : 'Rules: record, field, item, ignore, inline, split, anchor. Put the literal pattern in double quotes, e.g. record "Shipment: {group}".';
    if (!showTags) return;
    if (isTable) renderTableBuilder();
    else { renderManifestBuilder(); fitPatterns(); }
  }

  function tagBar(fields) {
    return '<div class="ip-tag-bar" aria-label="Field tags">' + fields.map((field) =>
      '<button type="button" class="ip-tag" draggable="true" data-field="' + field +
      '" aria-pressed="' + (field === tag) + '">' + esc(FIELDS[field]) + '</button>').join('') + '</div>';
  }

  function renderTableBuilder() {
    const profile = draft();
    let columns = [];
    if (hasSample() && sampleText.value.length <= MAX_SAMPLE_BYTES) {
      try { columns = sourceTable(sample(), profile)[profile.row - 1] ?? []; } catch { /* The preview shows source errors. */ }
    }
    if (by === 'position') columns = Array.from({ length: Math.min(200, profile.width || columns.length) }, (_, i) => columnLabel(i));
    const headings = [...new Set([...columns.map((col) => String(col ?? '').trim()).filter(Boolean), ...entries.map((entry) => entry.source)])];
    builder.innerHTML = tagBar(fieldOptions('table').filter((field) => field !== 'skip')) +
      '<div class="ip-column-list">' + headings.slice(0, 200).map((name) => {
        return '<label class="ip-column" data-source="' + esc(name) + '"><span>' + esc(name) + '</span><select aria-label="' +
          esc(name) + ' mapping">' + option('', 'Unmapped') + fieldMenu() + '</select></label>';
      }).join('') + '</div>' +
      '<div class="ip-controls"><label>' + (by === 'position' ? 'Column letter' : 'Column heading') +
      ' <input class="ip-column-name" maxlength="200"></label><label>Field<select class="ip-column-field">' +
      fieldMenu() + '</select></label>' + btn('ip-column-add', 'Add mapping') + '</div>';
    for (const column of builder.querySelectorAll('.ip-column')) {
      const key = normalizeHeading(column.dataset.source);
      column.querySelector('select').value = entries.find((entry) => normalizeHeading(entry.source) === key)?.field ?? '';
    }
  }

  function renderManifestBuilder() {
    builder.innerHTML = tagBar(Object.keys(FIELDS)) + '<div class="ip-pattern-list">' +
      entries.map((entry, index) => '<div class="ip-pattern"><label>' + esc(MANIFEST_RULES[entry.rule]) +
        ' <textarea class="ip-pattern-input" rows="1" data-index="' + index + '" maxlength="600" spellcheck="false">' +
        esc(entry.value) + '</textarea></label><button type="button" data-remove="' + index + '" aria-label="Remove rule">×</button></div>').join('') +
      '</div><div class="ip-controls"><label>Rule <select class="ip-rule">' +
      Object.entries(MANIFEST_RULES).map(([rule, label]) => option(rule, label)).join('') +
      '</select></label>' + btn('ip-rule-add', 'Add rule') + '</div>';
  }

  function fitPatterns() {
    for (const input of builder.querySelectorAll('.ip-pattern-input')) {
      input.style.height = 'auto';
      input.style.height = (input.scrollHeight + 2) + 'px';
    }
  }
  new ResizeObserver(fitPatterns).observe(q('.ip-layout'));
  function assign(source, field) {
    if (!source || by === 'position' && !/^[A-Z]{1,2}$/.test(source)) {
      message('Enter a column ' + (by === 'position' ? 'letter.' : 'heading.'));
      return;
    }
    entries = entries.filter((entry) => normalizeHeading(entry.source) !== normalizeHeading(source) && entry.field !== field);
    if (field) entries.push({ source, field });
    renderEditor();
    [...builder.querySelectorAll('.ip-column')].find((column) => column.dataset.source === source)?.querySelector('select')?.focus();
    refreshPreview();
  }

  function insertInto(input, field) {
    const start = input.selectionStart ?? input.value.length, end = input.selectionEnd ?? start;
    input.setRangeText('{' + field + '}', start, end, 'end');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.focus();
  }

  function insert(field) {
    if (editor === 'text') { insertInto(formatText, field); return; }
    if (type === 'manifest') {
      const input = target?.isConnected ? target : builder.querySelector('.ip-pattern-input');
      if (input) insertInto(input, field);
      else message('Add a rule before inserting a tag.');
    } else if (target?.isConnected) {
      assign(target.closest('.ip-column').dataset.source, field);
    } else message('Choose a column from the sample to receive this field.');
  }

  function refreshPreview() {
    clearTimeout(timer);
    const status = q('.ip-status'), results = q('.ip-results'), review = q('.ip-review');
    status.classList.remove('ip-problem');
    results.replaceChildren();
    review.disabled = true;
    try {
      const profile = draft();
      if (!profile.format.trim()) {
        status.textContent = 'Add format rules and a sample to preview cargo.';
        return;
      }
      validateProfile(profile, { named: false });
      if (!hasSample()) {
        status.textContent = 'Format ready. Add a sample to see how cargo will be read.';
        return;
      }
      const { rows, issues, pieces } = previewIntake(profile, sample());
      const included = rows.filter((row) => !row.excluded);
      const statusCount = issues.filter((issue) => issue.severity === 'warning').length +
        included.filter((row) => row.warnings.length || row.flag).length;
      const skipped = rows.length - included.length + issues.filter((issue) => issue.severity === 'skipped').length;
      status.textContent = included.length + ' cargo lines · ' + pieces + ' pieces · ' + skipped + ' skipped · ' + statusCount + ' to check';
      const fmt = new Intl.NumberFormat(undefined, { maximumFractionDigits: 4 });
      const cells = (row) => {
        const weight = row.qty && row.weight > 0 ? fmt.format(perPieceWeight(row.weight, row.qty, profile.weightBasis)) + ' ' + row.weightUnit : '—';
        const sourceWeight = row.weight === '' ? '—' : row.weight + ' ' + row.weightUnit;
        return [row.sourceLoc, [row.provenance.consolidationRef, row.provenance.consignmentRef].filter(Boolean).join(' / '),
          row.description, row.qty, [row.l, row.w, row.h].every(Boolean) ? [row.l, row.w, row.h].join(' × ') + ' ' + row.dimUnit : '—',
          sourceWeight, weight, row.excluded?.reason || [row.flag?.reason, ...row.warnings].filter(Boolean).join('; ') || 'Matched'];
      };
      const notes = [...issues.map(({ loc, message: note }) => loc + ': ' + note),
        ...rows.filter((row) => row.excluded || row.flag || row.warnings.length).map((row) => row.sourceLoc + ': ' + cells(row).at(-1))];
      results.innerHTML = (rows.length ? '<div class="ip-preview-scroll"><table><thead><tr>' +
        ['Source', 'Group / Sub-group', 'Description', 'Qty', 'Dimensions', profile.weightBasis === 'total' ? 'Line total' : 'Source weight', 'Per piece', 'Status']
          .map((heading) => '<th scope="col">' + heading + '</th>').join('') + '</tr></thead><tbody>' +
        rows.slice(0, 8).map((row) => '<tr>' + cells(row).map((cell) => '<td>' + esc(cell || '—') + '</td>').join('') + '</tr>').join('') +
        '</tbody></table></div>' : '') + (notes.length ? '<details><summary>Review ' + notes.length +
          ' notes</summary><ul>' + notes.map((note) => '<li>' + esc(note) + '</li>').join('') + '</ul></details>' : '');
      if (rows.length > 8) status.textContent += ' · showing first 8 lines';
      review.disabled = !included.length;
    } catch (error) {
      status.classList.add('ip-problem');
      status.textContent = error.message;
    }
  }

  function schedulePreview() {
    clearTimeout(timer);
    q('.ip-review').disabled = true;
    timer = setTimeout(refreshPreview, 180);
  }

  function persist(next) {
    localStorage.setItem(STORAGE, JSON.stringify(next));
    profiles = next;
  }

  function save() {
    try {
      const profile = validateProfile(draft()).profile;
      const collision = profiles.findIndex((saved) => normalizeHeading(saved.name) === normalizeHeading(profile.name));
      if (collision >= 0 && collision !== selected && !window.confirm('Replace the saved profile "' + profile.name + '"? Choose Cancel to rename this copy.')) return;
      const index = collision >= 0 ? collision : selected;
      if (index < 0 && profiles.length >= MAX_PROFILES) throw new Error('Delete or export an existing profile before saving another.');
      const next = [...profiles];
      if (index < 0) next.push(profile);
      else next[index] = profile;
      persist(next);
      selected = index < 0 ? next.length - 1 : index;
      refreshLibrary();
      message('Profile saved in this browser.');
    } catch (error) { message(error.message); }
  }

  const actions = q('.ip-actions');
  dialog.addEventListener('click', (event) => {
    if (!event.target.closest('.ip-actions summary')) actions.open = false;
  });
  dialog.addEventListener('cancel', (event) => {
    if (actions.open) { event.preventDefault(); actions.open = false; }
  });
  click('.ip-save', () => save());
  click('.ip-duplicate', () => {
    selected = -1;
    q('.ip-name').value = (value('.ip-name').slice(0, 74) + ' copy').trim();
    refreshLibrary();
    q('.ip-name').focus();
    message('Choose a name and save to keep this copy.');
  });
  click('.ip-delete', () => {
    if (selected < 0 || !window.confirm('Delete "' + profiles[selected].name + '" from this browser?')) return;
    try {
      persist(profiles.filter((_, index) => index !== selected));
      if (pasteIndex !== '') {
        const current = Number(pasteIndex);
        selectPasteProfile(current === selected ? '' : String(current > selected ? current - 1 : current));
      }
      selected = -1;
      setProfile(blankProfile(type));
      message('Profile deleted.');
    } catch (error) { message(error.message); }
  });
  click('.ip-export', () => {
    try {
      const profile = validateProfile(draft()).profile;
      const url = URL.createObjectURL(new Blob([JSON.stringify(profile, null, 2) + '\n'], { type: 'application/json' }));
      const link = document.createElement('a');
      link.href = url;
      link.download = (profile.name.replace(/[^\p{L}\p{N}._-]+/gu, '-').slice(0, 75) || 'profile') + '.loadnado-import.json';
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 3000);
      message('Exported the format only, without the shipment sample.');
    } catch (error) { message(error.message); }
  });
  click('.ip-import', () => q('.ip-json').click());
  q('.ip-json').addEventListener('change', async (event) => {
    const file = event.target.files[0];
    event.target.value = '';
    if (!file) return;
    try {
      if (file.size > MAX_PROFILE_BYTES) throw new Error('This profile file is too large.');
      const profile = validateProfile(JSON.parse(await file.text())).profile;
      if (!dialog.open) return;
      selected = -1;
      setProfile(profile);
      message('Profile loaded for review. Choose Save profile to keep a copy.');
    } catch (error) { message(error.message); }
  });

  function clearSheet() {
    ++fileRequest;
    sheet = null;
    sampleText.readOnly = false;
    q('.ip-file-name').textContent = '';
  }
  click('.ip-open', () => q('.ip-file').click());
  q('.ip-file').addEventListener('change', async (event) => {
    const file = event.target.files[0];
    event.target.value = '';
    if (!file) return;
    const request = ++fileRequest;
    try {
      if (file.size > MAX_SAMPLE_BYTES) throw new Error('This file is too large. Use a file under 4 MB.');
      const workbook = isXlsxFile(file);
      const data = workbook
        ? await readXlsx(await file.arrayBuffer(), { physicalRows: true, maxRows: 3000, maxColumns: 200 })
        : await file.text();
      if (request !== fileRequest || !dialog.open) return;
      if (workbook) {
        sheet = data;
        sampleText.value = data.slice(0, 8).map((row) => row.join('\t')).join('\n');
        sampleText.readOnly = true;
        q('.ip-file-name').textContent = file.name + ' (first sheet) ';
        const clear = document.createElement('button');
        clear.type = 'button'; clear.textContent = 'Remove file';
        clear.addEventListener('click', () => { clearSheet(); sampleText.value = ''; renderEditor(); refreshPreview(); });
        q('.ip-file-name').append(clear);
      } else {
        clearSheet();
        q('.ip-file-name').textContent = file.name;
        sampleText.value = data;
      }
      if (type === 'table' && by === 'position' && !value('.ip-width')) {
        q('.ip-width').value = sourceTable(sample(), draft())[Number(value('.ip-row')) - 1]?.length ?? '';
      }
      renderEditor();
      refreshPreview();
      message('');
    } catch (error) { message(error.message); }
  });

  function switchEditor(next) {
    if (next === editor) return;
    try {
      if (next === 'tags') entries = readDefinition(type, by, formatText.value);
      else formatText.value = writeDefinition(type, by, entries);
      editor = next;
      target = null;
      renderEditor();
      refreshPreview();
      message('');
    } catch (error) { message(error.message); }
  }
  click('.ip-tags', () => switchEditor('tags'));
  click('.ip-text', () => switchEditor('text'));
  click('.ip-insert', () => insert(value('.ip-insert-menu')));
  click('.ip-close', () => dialog.close());
  click('.ip-jump', () => {
    const preview = q('.ip-preview');
    preview.focus({ preventScroll: true });
    preview.scrollIntoView({ block: 'start' });
  });
  click('.ip-new', () => {
    selected = -1; setProfile(blankProfile(type)); message('');
  });
  click('.ip-example', () => {
    if (hasSample() && !window.confirm('Replace the current source sample with a synthetic example?')) return;
    clearSheet();
    sampleText.value = STARTERS[type].sample;
    selected = -1;
    setProfile({ ...blankProfile(type), name: type === 'table' ? 'Example table' : 'Example manifest',
      weightBasis: 'total', format: STARTERS[type].format });
    message('');
  });
  q('.ip-library').addEventListener('change', () => {
    selected = Number(value('.ip-library'));
    setProfile(profiles[selected] ?? blankProfile(type));
    message('');
  });
  for (const [selector, setting] of [['.ip-type', 'type'], ['.ip-by', 'by']]) {
    q(selector).addEventListener('change', () => {
      const next = value(selector);
      const current = setting === 'type' ? type : by;
      if (draft().format.trim() && !window.confirm('Switch format mode and clear the current mapping? Saved profiles are unchanged.')) {
        q(selector).value = current;
        return;
      }
      const profile = { ...draft(), [setting]: next, format: '' };
      selected = -1;
      setProfile(profile);
    });
  }
  for (const selector of ['.ip-row', '.ip-width', '.ip-delimiter']) {
    q(selector).addEventListener('change', () => { renderEditor(); refreshPreview(); });
  }
  for (const selector of ['.ip-dim', '.ip-weight', '.ip-basis', '.ip-qty']) q(selector).addEventListener('change', refreshPreview);
  formatText.addEventListener('input', schedulePreview);
  sampleText.addEventListener('input', () => {
    clearSheet();
    renderEditor();
    schedulePreview();
  });
  builder.addEventListener('focusin', (event) => {
    if (event.target.matches('.ip-pattern-input, .ip-column select')) target = event.target;
  });
  builder.addEventListener('input', (event) => {
    if (!event.target.matches('.ip-pattern-input')) return;
    entries[Number(event.target.dataset.index)].value = event.target.value;
    fitPatterns();
    schedulePreview();
  });
  builder.addEventListener('change', (event) => {
    const column = event.target.closest('.ip-column');
    if (column && event.target.matches('select')) assign(column.dataset.source, event.target.value);
  });
  builder.addEventListener('click', (event) => {
    const chip = event.target.closest('.ip-tag');
    if (chip) {
      tag = chip.dataset.field;
      for (const peer of builder.querySelectorAll('.ip-tag')) peer.setAttribute('aria-pressed', peer === chip);
      if (type === 'manifest' || target?.isConnected) insert(tag);
      return;
    }
    if (event.target.matches('.ip-column-add')) assign(value('.ip-column-name').trim(), value('.ip-column-field'));
    if (event.target.matches('.ip-rule-add')) {
      entries.push({ rule: value('.ip-rule'), value: '' }); renderEditor();
      builder.querySelector('.ip-pattern:last-child textarea')?.focus();
      refreshPreview();
    }
    if (event.target.matches('[data-remove]')) {
      entries.splice(Number(event.target.dataset.remove), 1); renderEditor(); refreshPreview();
    }
  });
  builder.addEventListener('dragstart', (event) => {
    const field = event.target.closest('.ip-tag')?.dataset.field;
    if (field) event.dataTransfer.setData('text/x-loadnado-field', field);
  });
  builder.addEventListener('dragover', (event) => {
    if (event.target.closest('.ip-column, .ip-pattern-input') && event.dataTransfer.types.includes('text/x-loadnado-field')) event.preventDefault();
  });
  builder.addEventListener('drop', (event) => {
    const field = event.dataTransfer.getData('text/x-loadnado-field');
    if (!Object.hasOwn(FIELDS, field)) return;
    const column = event.target.closest('.ip-column');
    if (column && fieldOptions('table').includes(field) && field !== 'skip') {
      event.preventDefault(); assign(column.dataset.source, field);
    }
    if (event.target.matches('.ip-pattern-input')) {
      event.preventDefault();
      // A drop appends to the pattern; click or use Insert to place a tag at a caret instead.
      event.target.setSelectionRange(event.target.value.length, event.target.value.length);
      insertInto(event.target, field);
    }
  });
  function reviewInput(profile, input) {
    const result = previewIntake(profile, input);
    if (!result.rows.length) {
      throw new Error('No cargo matched this profile. ' + (result.issues[0]?.message || 'Check the paste format.'));
    }
    const warnings = result.issues.filter((issue) => issue.severity === 'warning');
    if (warnings.length && !window.confirm(warnings.length + ' source warnings. Only matched cargo reaches review. Continue?')) return false;
    openReview(result, profile);
    return true;
  }

  click('.ip-review', () => {
    try {
      const profile = validateProfile(draft(), { named: false }).profile;
      if (reviewInput(profile, sample())) dialog.close();
    } catch (error) { message(error.message); }
  });

  button.addEventListener('click', () => {
    if (!isBetaOn(INTAKE_PROFILES_BETA)) return;
    if (!hasSample()) sampleText.value = pastedText();
    renderEditor();
    refreshPreview();
    dialog.showModal();
  });
  setProfile(blankProfile());
  return (text) => {
    if (!isBetaOn(INTAKE_PROFILES_BETA) || pasteProfile.value === '') return false;
    reviewInput(profiles[Number(pasteProfile.value)], { text });
    return true;
  };
}
