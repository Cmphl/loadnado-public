import { subscribe } from '../core/state.js';
import { activePlanTab, addPlanTab, hasPlanTabs, nextTabName, planTabs, planViewRevision, renamePlanTab, selectPlanTab, transferGroup } from '../core/plan-tabs.js';
import { isBetaOn, onBeta, PLAN_TABS_BETA } from './beta.js';
import { backUpBeforePlanTabs, getDoc } from './document.js';
import { openContextMenu } from './context-menu.js';
import { progress } from './progress.js';
import { session } from './session.js';

const DRAG_TYPE = 'application/x-loadnado-tab-group';
function button(label, click) {
  const control = document.createElement('button');
  control.type = 'button';
  control.textContent = label;
  control.addEventListener('click', click);
  return control;
}

export function mountPlanTabs(root) {
  root.innerHTML = '<div class="plan-tab-list" role="tablist" aria-label="Planning workspaces"></div><div class="plan-tab-actions"></div><span class="plan-tab-status" role="status"></span>';
  const list = root.querySelector('.plan-tab-list');
  const actions = root.querySelector('.plan-tab-actions');
  const status = root.querySelector('.plan-tab-status');
  const dialog = document.createElement('dialog');
  dialog.className = 'plan-tab-dialog';
  dialog.innerHTML = '<form><h3></h3><small class="plan-tab-format-note" hidden></small><label>Tab name <input required maxlength="60"></label><p role="status"></p><div><button type="button">Cancel</button><button type="submit">Save</button></div></form>';
  document.body.append(dialog);
  const form = dialog.querySelector('form');
  const input = form.querySelector('input');
  let saveName;
  dialog.querySelector('[type=button]').addEventListener('click', () => dialog.close());
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    try { saveName(input.value); dialog.close(); list.querySelector('[aria-selected=true]')?.focus(); }
    catch (error) { form.querySelector('p').textContent = error.message; }
  });

  function assertEditable() {
    const doc = getDoc();
    if (doc.locked || doc.status === 'upgrade' || doc.status === 'conflict') throw new Error('This plan cannot be edited right now.');
    if (progress.isActive()) throw new Error('Wait for the current task to finish.');
  }
  function editName(title, name, apply) {
    const revision = planViewRevision();
    const linkedUpgrade = !hasPlanTabs() && !!getDoc().handle;
    const note = form.querySelector('.plan-tab-format-note');
    note.hidden = !linkedUpgrade;
    note.textContent = linkedUpgrade ? 'A compatible backup will download first. The tabbed file requires a newer Loadnado.' : '';
    form.querySelector('[type=submit]').textContent = linkedUpgrade ? 'Back up and continue' : 'Save';
    form.querySelector('h3').textContent = title;
    dialog.setAttribute('aria-label', title);
    form.querySelector('p').textContent = '';
    input.value = name;
    saveName = (value) => {
      assertEditable();
      if (planViewRevision() !== revision) throw new Error('The active plan changed. Reopen this dialog.');
      if (linkedUpgrade) {
        const name = value.trim();
        if (!name || planTabs().some((tab) => tab.name.toLowerCase() === name.toLowerCase())) {
          throw new Error('Enter a distinct tab name.');
        }
        backUpBeforePlanTabs();
      }
      apply(value);
    };
    dialog.showModal();
    input.select();
  }

  function move(groupId, targetId) {
    try {
      assertEditable();
      transferGroup(groupId, targetId);
      status.textContent = 'Group moved to ' + planTabs().find((tab) => tab.id === targetId).name + '.';
    } catch (error) { status.textContent = error.message; }
  }

  function render() {
    const enabled = isBetaOn(PLAN_TABS_BETA);
    root.hidden = !enabled && !hasPlanTabs();
    status.textContent = '';
    list.replaceChildren();
    actions.replaceChildren();
    if (root.hidden) return;
    const entries = planTabs();
    for (const [index, tab] of entries.entries()) {
      const selected = tab.id === activePlanTab();
      const control = button(tab.name, () => {
        if (progress.isActive()) return;
        selectPlanTab(tab.id);
        list.querySelector('[aria-selected=true]')?.focus();
      });
      control.setAttribute('role', 'tab');
      control.setAttribute('aria-selected', String(selected));
      control.setAttribute('aria-controls', 'app-main');
      control.tabIndex = selected ? 0 : -1;
      control.addEventListener('keydown', (event) => {
        const last = entries.length - 1;
        const keys = { ArrowLeft: index === 0 ? last : index - 1, ArrowRight: index === last ? 0 : index + 1, Home: 0, End: last };
        if (!Object.hasOwn(keys, event.key)) return;
        event.preventDefault();
        list.children[keys[event.key]].click();
      });
      control.addEventListener('dragover', (event) => {
        if (selected || !event.dataTransfer.types.includes(DRAG_TYPE)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = 'move';
        control.classList.add('tab-drop-target');
      });
      control.addEventListener('dragleave', () => control.classList.remove('tab-drop-target'));
      control.addEventListener('drop', (event) => {
        control.classList.remove('tab-drop-target');
        const source = event.dataTransfer.getData(DRAG_TYPE);
        if (selected || !source) return;
        event.preventDefault();
        try {
          const payload = JSON.parse(source);
          if (payload.revision === planViewRevision()) move(payload.groupId, tab.id);
        } catch { /* not a valid group payload */ }
      });
      list.append(control);
    }
    if (enabled) {
      const add = button('+', () => editName('New tab', nextTabName(), addPlanTab));
      add.setAttribute('aria-label', 'New tab');
      actions.append(add);
    }
    if (hasPlanTabs()) {
      const { id, name } = entries.find((tab) => tab.id === activePlanTab());
      actions.append(button('Rename tab', () => editName('Rename tab', name, (value) => renamePlanTab(id, value))));
    }
  }

  const otherTabs = () => planTabs().filter((tab) => tab.id !== activePlanTab());
  function moveMenu(group) {
    const revision = planViewRevision();
    return otherTabs().map((tab) => ({ label: 'Move to tab: ' + tab.name, action: () => {
      if (revision === planViewRevision()) move(group.id, tab.id);
    } }));
  }

  subscribe((event) => {
    if (event.type !== 'state:load') return;
    if (event.tabbed) {
      session.activeGroupId = null;
      session.highlightIds = null;
      session.spotGroup = null;
      session.hiddenTrucks.clear();
    }
    render();
  });
  onBeta(({ id }) => { if (id === PLAN_TABS_BETA) render(); });
  render();
  return { moveMenu, addHandle(row, group) {
    if (!otherTabs().length) return;
    const handle = button('⠿', (event) => {
      event.stopPropagation();
      const box = handle.getBoundingClientRect();
      openContextMenu(box.left, box.bottom, moveMenu(group));
    });
    handle.className = 'plan-tab-drag';
    handle.title = 'Drag to a tab or choose a destination';
    handle.setAttribute('aria-label', 'Move ' + group.label + ' to tab');
    handle.draggable = true;
    handle.addEventListener('dragstart', (event) => {
      event.stopPropagation();
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData(DRAG_TYPE, JSON.stringify({ groupId: group.id, revision: planViewRevision() }));
    });
    row.append(handle);
  } };
}
