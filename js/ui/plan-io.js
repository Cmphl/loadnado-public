// ui/plan-io.js — the "Plan" toolbar: reports, Excel, labels, and Clear. File control (Save / Open /
// the sync status chip / autosave) moved to ui/document.js, which owns the single active document and
// its persistence; the Save…/Open… buttons here delegate to it. Firefox/Safari (no File System
// Access) still get a plain file-input open + download save through the document controller.

import { state, resetState, withAction } from '../core/state.js';
import { hasPlanTabs, planViewRevision } from '../core/plan-tabs.js';
import { canSaveLinkedFile } from './file-sync.js';
import { buildPlanSheets } from '../core/export.js';
import { buildXlsx } from '../core/xlsx.js';
import { openReport, openMaster } from './report.js';
import { openCrewReport } from './crew-report.js';
import { openLabelDialog } from './label-order.js';
import { session } from './session.js';
import { ICON } from './icons.js';
import { buildDiagnostics, downloadJson } from './diagnostics.js';
import { DIAG_CONTENTS } from './diagnostics-text.js';
import { confirmDialog } from './confirm.js';

const prefs = () => ({ lengthUnit: session.lengthUnit, weightUnit: session.weightUnit, volumeUnit: session.volumeUnit, gridStep: session.gridStep });

/**
 * @param {HTMLElement} root
 * @param {{doc:import('./document.js')}} deps  the document controller (file transitions live there)
 */
export function mountPlanBar(root, { doc } = {}) {
  root.innerHTML = `
    <div class="pb-grp"><span class="pb-grp-l">Reports</span>
      <button type="button" class="pb-btn pb-report" title="Printable one-page loading report for the active trailer">${ICON.fileDescription}<span>Load report</span></button>
      <button type="button" class="pb-btn pb-master" title="Master manifest across all trailers — cross-trailer roll-up + per-trailer breakdown">${ICON.listDetails}<span>Master manifest</span></button>
      <button type="button" class="pb-btn pb-crew" title="Crew load plan — language-independent sequence cards + a door poster">${ICON.clipboardList}<span>Crew report</span></button>
      <button type="button" class="pb-btn pb-xlsx" title="Download the manifest + summary as an Excel workbook">${ICON.fileSpreadsheet}<span>Excel</span></button>
    </div>
    <span class="pb-sep"></span>
    <div class="pb-grp"><span class="pb-grp-l">Plan</span>
      <button type="button" class="pb-btn pb-open" title="Open a saved plan file">${ICON.folderOpen}<span>Open…</span></button>
      <button type="button" class="pb-btn pb-save" title="Save the plan to a file (autosaves into it where the browser supports it)">${ICON.deviceFloppy}<span>Save…</span></button>
      <button type="button" class="pb-btn pb-labels" title="Choose which identity field (Group / Sub-group / Description) is the primary label per view — saved with the plan">${ICON.listDetails}<span>Labels…</span></button>
    </div>
    <span class="pb-status" aria-live="polite"></span>
    <button type="button" class="pb-btn pb-danger pb-clear" title="Remove all cargo, groups, trailers, and placements">${ICON.trash}<span>Clear</span></button>
`;

  let statusTimer = null;
  const status = (t) => {
    const el = root.querySelector('.pb-status'); el.textContent = t;
    clearTimeout(statusTimer); statusTimer = setTimeout(() => { if (el.textContent === t) el.textContent = ''; }, 3500);
  };

  // --- Reports ---
  root.querySelector('.pb-labels').addEventListener('click', () => openLabelDialog());
  root.querySelector('.pb-report').addEventListener('click', () => { if (!openReport()) status('No active trailer to report'); });
  root.querySelector('.pb-master').addEventListener('click', () => { if (!openMaster()) status('No trailers to roll up'); });
  root.querySelector('.pb-crew').addEventListener('click', () => { if (!openCrewReport()) status('No cargo to build a crew plan'); });
  root.querySelector('.pb-xlsx').addEventListener('click', () => {
    try {
      const bytes = buildXlsx(buildPlanSheets(prefs()));
      const blob = new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
      const a = document.createElement('a'); a.href = URL.createObjectURL(blob);
      a.download = `loadnado-plan-${new Date().toISOString().slice(0, 10)}.xlsx`; a.click(); URL.revokeObjectURL(a.href);
      status('Excel exported');
    } catch (e) { status('Excel export failed: ' + e.message); }
  });

  // --- Save / Open: delegate to the document controller (FSA → sync; else download / file-input) ---
  const saveButton = root.querySelector('.pb-save');
  const refreshSaveLabel = ({ handle }) => {
    const label = handle ? 'Save' : canSaveLinkedFile() ? 'Save As…' : 'Download copy';
    saveButton.querySelector('span').textContent = label;
    saveButton.title = handle ? 'Write changes to the linked plan file' : 'Save a separate plan file';
  };
  refreshSaveLabel(doc.getDoc());
  doc.onDoc(refreshSaveLabel);
  saveButton.addEventListener('click', async () => {
    const result = await doc.saveOrSaveAs();
    if (result === 'download') status('Download requested');
    else if (result) status('Saved to file');
    else if (doc.getDoc().status === 'not-written') status('Allow editing to save to the linked file');
  });
  root.querySelector('.pb-open').addEventListener('click', async () => {
    try {
      if (await doc.openViaPicker()) {
        const opened = doc.getDoc();
        status(opened.handle ? 'Plan opened' :
          opened.localSave === 'failed' ? 'Plan opened — browser autosave failed' : 'Plan opened as a browser copy');
      }
    }
    catch (err) { status('Open failed: ' + err.message); }
  });

  // In-page confirm (not window.confirm): the desktop build's native dialog returns keyboard focus
  // to the window with a brief invisible lag — a click re-activates it, but the next few keystrokes
  // into any field land nowhere until then. Same class of bug 0.7.72 already fixed for rename's old
  // window.prompt(); this was the one remaining native dialog.
  root.querySelector('.pb-clear').addEventListener('click', async () => {
    const revision = planViewRevision();
    const tabbed = hasPlanTabs();
    const ok = await confirmDialog({
      title: tabbed ? 'Clear the current tab?' : 'Clear the current plan?',
      message: tabbed ? 'This removes all cargo, groups, trucks, and placements from this tab only.' : 'This removes all cargo, groups, trucks, and placements.',
      confirmLabel: 'Clear', danger: true,
    });
    if (!ok || revision !== planViewRevision()) return;
    withAction({ label: 'Clear plan tab', category: 'plan' }, () =>
      resetState({ items: [], groups: [], trucks: [], placements: [], activeTruckId: null }, { tabEdit: tabbed, tabbed }));
    status('Cleared');
  });

  // A deliberate shortcut exports a redacted support summary, not the load plan.
  window.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.shiftKey && (e.key === 'D' || e.key === 'd')) {
      e.preventDefault();
      try { downloadJson('loadnado-diagnostics', buildDiagnostics()); status(`Diagnostics file exported. ${DIAG_CONTENTS}`); }
      catch (err) { status('Diagnostics failed: ' + err.message); }
    }
  });
}
