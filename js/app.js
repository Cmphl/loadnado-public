// app.js — the composition root. Mounts every view pane into the shell and seeds state.
// Owns nothing itself: shared display state lives in ui/session.js, cargo data in
// core/state.js, and "what document am I in" in ui/document.js. Panes subscribe to state
// and repaint themselves, so adding one is a mount call here and nothing else.
//
// (It began as boot glue for the entry form and verify card alone — build steps 2+3 of the
// original order — and the header said so for a long time after it stopped being true.)

import { state, addTruck, setActiveTruck, unplace, nextNumberedLabel, moveToStandby, moveToStaging, setShipped, resolveCargoState, groupStateSplit, addItem, addGroup } from './core/state.js';
import { createItem, createGroup } from './core/model.js';
import { truckFromEquipment } from './core/equipment.js';
import { session } from './ui/session.js';
import { mountEntryForm } from './ui/entry-form.js';
import { mountImportPanel } from './ui/import-panel.js';
import { mountVerifyCard } from './ui/verify-card.js';
import { mountAiSettings } from './ui/ai.js';
import { mountEquipmentSettings } from './ui/equipment-settings.js';
import { mountBetaSettings } from './ui/beta-settings.js';
import { mountFileNameSettings } from './ui/file-names.js';
import { mountStaging } from './ui/staging.js';
import { mountTrucks } from './ui/trucks.js';
import { mountManifest } from './ui/manifest.js';
import { mountManifestTable } from './ui/manifest-table.js';
import { mountLifecyclePanel } from './ui/lifecycle-panel.js';
import { mountTrailerViews } from './render/trailer-views.js';
import { mountPlanBar } from './ui/plan-io.js';
import { mountDocument, restoreLocal, consumePendingHistory } from './ui/document.js';
import { mountChooser } from './ui/chooser.js';
import { mountEditDialog } from './ui/edit-dialog.js';
import { mountReport } from './ui/report.js';
import { mountCrewReport } from './ui/crew-report.js';
import { mountAutopackDialog } from './ui/autopack-dialog.js';
import { mountLabelDialog } from './ui/label-order.js';
import { mountTerms } from './ui/terms.js';
import { mountFeedback } from './ui/feedback.js';
import { mountChangelog } from './ui/changelog.js';
import { mountHistory } from './ui/history.js';
import { mountWorkspaceRail } from './ui/workspace-rail.js';
import { mountHotkeyButton } from './ui/hotkeys.js';
import { mountPlaceMode } from './ui/place-mode.js';
import { mountPlanTabs } from './ui/plan-tabs.js';
import { hasPlanTabs } from './core/plan-tabs.js';
import { initHistory, undo, redo, jumpTo, historyList, canUndo, canRedo } from './core/history.js';
import { APP_VERSION } from './version.js';
import { installCrashHandler } from './ui/crash.js';
import { progress, tick } from './ui/progress.js';

// Safety net FIRST: any error during boot (or later) is captured as a diagnostic dump.
installCrashHandler();

// Boot behind a short loading screen. The step log is the crash breadcrumb — if boot dies, the last
// line tells us where. Yields (tick) let the overlay paint between the heavy synchronous phases.
async function boot() {
  progress.begin('Starting Loadnado');

  progress.step('Restoring saved plan…', 0.15);
  await tick();
  const hadLocal = restoreLocal(); // localStorage crash-safety copy (internally try/catches a corrupt plan)
  if (state.trucks.size === 0 && !hasPlanTabs()) { // seed one trailer on a fresh/empty plan
    const t = truckFromEquipment('dv53');
    t.label = nextNumberedLabel(t.label); // "53' dry van 1"
    addTruck(t); setActiveTruck(t.id);
  }
  initHistory(consumePendingHistory()); // after restore/seed; resume the saved timeline if present

  progress.step('Building workspace…', 0.5);
  await tick();
  const editDialog = mountEditDialog(document.getElementById('edit-dialog'));
  mountReport(document.getElementById('report-dialog'));
  mountCrewReport(document.getElementById('crew-report-dialog'));
  mountAutopackDialog(document.getElementById('autopack-dialog'));
  mountLabelDialog(document.getElementById('label-dialog'));
  const tabs = mountPlanTabs(document.getElementById('plan-tabs'));
  mountManifestTable(document.getElementById('manifest-table'), { onEdit: editDialog.open, tabs });
  mountHotkeyButton(document.getElementById('wk-hotkeys'));
  mountLifecyclePanel(document.getElementById('standby'));
  mountEntryForm(document.getElementById('entry'));
  mountImportPanel(document.getElementById('import'));
  mountTrucks(document.getElementById('trucks'));
  const views = mountTrailerViews(document.getElementById('views'), { onEdit: editDialog.open });
  mountStaging(document.getElementById('staging'), { onDragStart: views.startDragFromStaging, onPalletDragStart: views.startPalletDrag, onEdit: editDialog.open });
  mountManifest(document.getElementById('manifest'));
  mountVerifyCard(document.getElementById('verify'));   // vestigial: mounted into a hidden holder, disabled in UI
  mountFileNameSettings(document.getElementById('file-name-settings'));
  mountAiSettings(document.getElementById('ai-settings')); // now lives in the header ☰ → Settings popup
  mountEquipmentSettings(document.getElementById('equipment-settings')); // editable per-equipment gross weight limits
  mountBetaSettings(document.getElementById('beta-settings'));         // opt-in switches for unfinished features
  mountHistory(document.getElementById('history'));
  const placeMode = mountPlaceMode(); // rapid placement HUD + Select↔Placing state machine

  // Active-document controller (single doc; New/Open/Save-As guarded transitions) + its launch chooser.
  // The chooser and controller reference each other, so wire the chooser's handlers through a ref.
  let docCtl = null;
  const openChangelog = mountChangelog(document.getElementById('changelog-dialog'));
  document.getElementById('changelog-link').addEventListener('click', openChangelog);
  const chooser = mountChooser({
    onChangelog: openChangelog,
    onNew: () => docCtl.newDocument(),
    onOpenRecent: (id) => docCtl.openRecent(id),
    onOpenFile: () => docCtl.openViaPicker(),
  });
  docCtl = mountDocument(document.getElementById('doc-bar'), { openChooser: chooser.open });
  mountWorkspaceRail(document.getElementById('wk-rail'), { doc: docCtl }); // activity rail + header ☰ File menu
  mountPlanBar(document.getElementById('plan-bar'), { doc: docCtl });
  mountTerms(document.getElementById('app-foot'), document.getElementById('terms-dialog'));
  mountFeedback(document.getElementById('feedback-dialog'));

  const verEl = document.getElementById('app-ver');
  if (verEl) verEl.textContent = APP_VERSION;

  // Expose for live acceptance checks in the console.
  window.LOADNADO = { state, unplace, history: { undo, redo, jumpTo, historyList, canUndo, canRedo }, place: placeMode,
    lifecycle: { moveToStandby, moveToStaging, setShipped, resolveCargoState, groupStateSplit },
    doc: docCtl, // active-document controller (file-control acceptance checks)
    _fx: { addItem, addGroup, createItem, createGroup } }; // fixture helpers for console/tests

  progress.step('Ready', 1);
  await tick();
  progress.end();

  // After loading: reopen the last file, recover local work, show recents, or start in the planner.
  await docCtl.resolveLaunch({ hadLocal });
}
// Gear toggle: the AI key + group-verification cards live in a collapsed panel so they
// don't clutter the intake column. Click the ⚙ to reveal/hide them.
boot();
