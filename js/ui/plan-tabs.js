import { mountTabReorder } from './tab-reorder.js';
import { subscribe } from '../core/state.js';
import { activePlanTab, addPlanTab, deletePlanTab, hasPlanTabs, nextTabName, planTabs, planViewRevision,
  renamePlanTab, reorderPlanGroup, reorderPlanTab, selectPlanTab, transferGroup, visiblePlanGroups } from '../core/plan-tabs.js';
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
  root.innerHTML = '<span class="plan-tab-status" role="status"></span><div class="plan-tab-row"><div class="plan-tab-list" role="tablist" aria-label="Planning workspaces"></div><div class="plan-tab-actions"></div></div>';
  const list = root.querySelector('.plan-tab-list');
  const actions = root.querySelector('.plan-tab-actions');
  const status = root.querySelector('.plan-tab-status');
  const picker = document.createElement('select');
  picker.title = 'Switch tab';
  picker.setAttribute('aria-label', 'Switch tab');
  picker.addEventListener('change', () => {
    list.children[picker.selectedIndex].querySelector('[role=tab]').click();
    picker.value = activePlanTab();
  });
  const dialog = document.createElement('dialog');
  dialog.className = 'plan-tab-dialog';
  dialog.innerHTML = '<form><h3></h3><label>Tab name<input required maxlength="60" autocomplete="off"></label><small class="plan-tab-format-note" hidden></small><p role="alert"></p><div><button class="plan-tab-delete" type="button">Delete tab…</button><button class="plan-tab-cancel" type="button">Cancel</button><button type="submit">Save</button></div></form>';
  document.body.append(dialog);
  const form = dialog.querySelector('form');
  const input = form.querySelector('input');
  let saveName, editingTab;
  dialog.querySelector('.plan-tab-cancel').addEventListener('click', () => dialog.close());
  const deleteButton = dialog.querySelector('.plan-tab-delete');
  const removal = document.createElement('dialog');
  removal.className = 'plan-tab-dialog plan-tab-removal';
  removal.setAttribute('aria-labelledby', 'plan-tab-delete-title');
  removal.innerHTML = '<form><h3 id="plan-tab-delete-title"></h3>' +
    '<fieldset><legend>What should happen to the shipments?</legend>' +
    '<label><input required type="radio" name="shipments" value="move">Move shipments to another tab</label>' +
    '<label class="plan-tab-target" hidden>Destination tab<select></select></label>' +
    '<label><input required type="radio" name="shipments" value="delete">Delete all shipments in this tab</label>' +
    '</fieldset><p class="plan-tab-delete-detail"></p><p role="alert"></p>' +
    '<div><button type="button">Cancel</button><button type="submit" disabled>Delete tab</button></div></form>';
  document.body.append(removal);
  const removalForm = removal.querySelector('form');
  const target = removalForm.querySelector('select');
  const submitRemoval = removalForm.querySelector('[type=submit]');
  const errorText = removalForm.querySelector('[role=alert]');
  const detail = removalForm.querySelector('.plan-tab-delete-detail');
  let removeTab;

  function updateRemoval() {
    const choice = removalForm.elements.shipments.value;
    const moving = choice === 'move';
    target.closest('label').hidden = !moving;
    target.required = moving;
    submitRemoval.disabled = !choice || (moving && !target.value);
    submitRemoval.textContent = moving ? 'Move shipments and delete tab' : 'Delete tab and shipments';
    detail.textContent = moving ? 'Cargo, equipment, and placements move together. The destination keeps its existing plan.' :
      choice ? 'This also removes this tab’s equipment and placements. You can undo it in History.' : '';
  }
  removalForm.addEventListener('change', updateRemoval);
  removalForm.querySelector('[type=button]').addEventListener('click', () => removal.close());
  removalForm.addEventListener('submit', (event) => {
    event.preventDefault();
    if (submitRemoval.disabled) return;
    try {
      removeTab(removalForm.elements.shipments.value === 'move' ? target.value : null);
      removal.close();
      list.querySelector('[aria-selected=true]')?.focus();
    } catch (error) { errorText.textContent = error.message; }
  });
  deleteButton.addEventListener('click', () => {
    const tab = editingTab;
    if (planViewRevision() !== tab.revision) { form.querySelector('[role=alert]').textContent = 'The plan changed. Open Edit tab again.'; return; }
    removalForm.reset();
    errorText.textContent = '';
    removalForm.querySelector('h3').textContent = 'Delete ' + tab.name + '?';
    target.replaceChildren(new Option('Choose a tab', ''),
      ...planTabs().filter((entry) => entry.id !== tab.id).map((entry) => new Option(entry.name, entry.id)));
    removeTab = guardedEdit((targetId) => deletePlanTab(tab.id, { targetId }), false);
    updateRemoval();
    dialog.close();
    removal.showModal();
  });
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
  function guardedEdit(apply, linkedUpgrade) {
    const revision = planViewRevision();
    return (value) => {
      assertEditable();
      if (planViewRevision() !== revision) throw new Error('The active plan changed. Try again.');
      if (linkedUpgrade) {
        const name = value.trim();
        if (!name || planTabs().some((tab) => tab.name.toLowerCase() === name.toLowerCase())) {
          throw new Error('Enter a distinct tab name.');
        }
        backUpBeforePlanTabs();
      }
      apply(value);
    };
  }

  function newTab() {
    try { assertEditable(); }
    catch (error) { status.textContent = error.message; return; }
    const linkedUpgrade = !hasPlanTabs() && !!getDoc().handle;
    const create = guardedEdit(addPlanTab, linkedUpgrade);
    const hint = linkedUpgrade
      ? 'Confirm to download a compatible backup and upgrade this file to support tabs.'
      : '';
    status.textContent = hint;
    const draft = document.createElement('form');
    draft.className = 'plan-folder plan-tab-draft';
    draft.innerHTML = '<svg aria-hidden="true"><path d="M .5 37.5 C 17 37.5 11 1 29 1 H 139 C 157 1 151 37.5 167.5 37.5"/></svg>' +
      '<input aria-label="New tab name" maxlength="60" autocomplete="off" spellcheck="false">' +
      '<button type="submit" title="Create tab (Enter)" aria-label="Create tab">&#10003;</button>';
    const field = draft.querySelector('input');
    field.value = nextTabName();
    field.title = 'Enter to create, Escape to cancel';
    const add = actions.querySelector('.plan-tab-add');
    function cancel() {
      if (!draft.isConnected) return;
      draft.replaceWith(add);
      status.textContent = '';
      layout();
    }
    draft.addEventListener('keydown', event => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      cancel();
      add.focus();
    });
    draft.addEventListener('focusout', () => {
      // A successful submit replaces the whole strip. Never mutate it mid-render.
      queueMicrotask(() => {
        if (!draft.contains(document.activeElement)) cancel();
      });
    });
    draft.querySelector('button').addEventListener('mousedown', event => event.preventDefault());
    field.addEventListener('input', () => {
      field.removeAttribute('aria-invalid');
      status.textContent = hint;
    });
    draft.addEventListener('submit', event => {
      event.preventDefault();
      try {
        create(field.value);
        list.querySelector('[aria-selected=true]').focus();
      } catch (error) {
        status.textContent = error.message;
        field.setAttribute('aria-invalid', 'true');
        field.focus();
        field.select();
      }
    });
    add.replaceWith(draft);
    layout();
    field.focus();
    field.select();
  }

  function editTab(tab) {
    const title = 'Edit tab';
    editingTab = { ...tab, revision: planViewRevision() };
    deleteButton.disabled = planTabs().length < 2;
    deleteButton.title = deleteButton.disabled ? 'Keep at least one tab in the plan' : '';
    const linkedUpgrade = !hasPlanTabs() && !!getDoc().handle;
    const note = form.querySelector('.plan-tab-format-note');
    note.hidden = !linkedUpgrade;
    note.textContent = linkedUpgrade ? 'A compatible backup will download first. The tabbed file requires a newer Loadnado.' : '';
    form.querySelector('[type=submit]').textContent = linkedUpgrade ? 'Back up and continue' : 'Save';
    form.querySelector('h3').textContent = title;
    dialog.setAttribute('aria-label', title);
    form.querySelector('p').textContent = '';
    input.value = tab.name;
    saveName = guardedEdit((value) => renamePlanTab(tab.id, value), linkedUpgrade);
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

  function reorder(from, to, keyboard = false) {
    const entries = planTabs();
    if (!entries[to] || from === to) return;
    try {
      assertEditable();
      reorderPlanTab(entries[from].id, to);
      const target = list.children[to];
      if (keyboard) target.querySelector('[role=tab]').focus({ preventScroll: true });
      reveal(target);
    } catch (error) { status.textContent = error.message; }
  }
  const cancelDrag = mountTabReorder(list, reorder);
  list.addEventListener('wheel', event => {
    if (!event.deltaY || event.ctrlKey || list.scrollWidth <= list.clientWidth) return;
    const before = list.scrollLeft;
    list.scrollLeft += event.deltaY;
    if (before !== list.scrollLeft) event.preventDefault();
  }, { passive: false });

  function render() {
    cancelDrag();
    const enabled = isBetaOn(PLAN_TABS_BETA);
    root.hidden = !enabled && !hasPlanTabs();
    status.textContent = '';
    list.replaceChildren();
    actions.replaceChildren();
    if (root.hidden) return;
    const entries = planTabs();
    picker.replaceChildren(...entries.map(tab => new Option(tab.name, tab.id)));
    picker.value = activePlanTab();
    picker.hidden = true;
    for (const [index, tab] of entries.entries()) {
      const folder = document.createElement('div');
      folder.className = 'plan-folder';
      folder.setAttribute('role', 'presentation');
      folder.innerHTML = '<svg aria-hidden="true"><path/></svg>';
      const edit = () => editTab(tab);
      const selected = tab.id === activePlanTab();
      const control = button(tab.name, () => {
        if (progress.isActive()) return;
        selectPlanTab(tab.id);
        list.querySelector('[aria-selected=true]')?.focus();
      });
      control.title = tab.name + ' - Drag to reorder, F2 to edit';
      control.setAttribute('aria-keyshortcuts', 'F2 Shift+ArrowLeft Shift+ArrowRight');
      const label = document.createElement('span');
      label.textContent = tab.name;
      control.replaceChildren(label);
      control.setAttribute('role', 'tab');
      control.setAttribute('aria-selected', String(selected));
      control.setAttribute('aria-controls', 'manifest-table plan-workspace');
      control.tabIndex = selected ? 0 : -1;
      control.addEventListener('keydown', (event) => {
        if (event.key === 'F2') { event.preventDefault(); edit(); return; }
        if (event.shiftKey && ['ArrowLeft', 'ArrowRight'].includes(event.key)) {
          event.preventDefault();
          reorder(index, index + (event.key === 'ArrowLeft' ? -1 : 1), true);
          return;
        }
        const last = entries.length - 1;
        const keys = { ArrowLeft: index === 0 ? last : index - 1, ArrowRight: index === last ? 0 : index + 1, Home: 0, End: last };
        if (!Object.hasOwn(keys, event.key)) return;
        event.preventDefault();
        list.children[keys[event.key]].querySelector('[role=tab]').click();
      });
      folder.addEventListener('dragover', (event) => {
        if (selected || !event.dataTransfer.types.includes(DRAG_TYPE)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = 'move';
        folder.classList.add('tab-drop-target');
      });
      folder.addEventListener('dragleave', () => folder.classList.remove('tab-drop-target'));
      folder.addEventListener('drop', (event) => {
        folder.classList.remove('tab-drop-target');
        const source = event.dataTransfer.getData(DRAG_TYPE);
        if (selected || !source) return;
        event.preventDefault();
        try {
          const payload = JSON.parse(source);
          if (payload.revision === planViewRevision()) move(payload.groupId, tab.id);
        } catch { /* not a valid group payload */ }
      });
      const pen = button('', edit);
      pen.className = 'plan-tab-edit';
      pen.title = 'Edit tab: ' + tab.name;
      pen.setAttribute('aria-label', pen.title);
      pen.tabIndex = selected ? 0 : -1;
      pen.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 5l4 4M4 20l4.5-1 12-12a2.9 2.9 0 0 0-4-4l-12 12z"/></svg>';
      folder.append(control, pen);
      list.append(folder);
    }
    if (enabled) {
      const add = button('+', newTab);
      add.className = 'plan-tab-add';
      add.title = 'New tab';
      add.setAttribute('aria-label', 'New tab');
      add.innerHTML = '<svg width="18" height="18" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-linecap="round" stroke-width="1.8" aria-hidden="true"><path d="M8 3v10M3 8h10"/></svg>';
      actions.append(add);
    }
    actions.append(picker);
    layout();
  }

  function reveal(folder) {
    const left = folder.offsetLeft, right = left + folder.offsetWidth;
    if (left < list.scrollLeft) list.scrollLeft = left;
    else if (right > list.scrollLeft + list.clientWidth) list.scrollLeft = right - list.clientWidth;
  }

  function layout() {
    if (!list.clientWidth || !list.children.length) return;
    let clipped = false;
    for (const folder of list.children) {
      const w = folder.offsetWidth;
      const y = folder.offsetHeight - (folder.matches(':has([aria-selected=true])') ? 0.5 : 1.5);
      // Fixed shoulders so the curvature is identical on short and long labels.
      folder.querySelector('path').setAttribute('d',
        'M .5 '+y+' C 17 '+y+' 11 1 29 1 H '+(w-29)+' C '+(w-11)+' 1 '+(w-17)+' '+y+' '+(w-.5)+' '+y);
      const label = folder.querySelector('span');
      clipped ||= label.scrollWidth > label.clientWidth;
    }
    const available = list.clientWidth + (picker.hidden ? 0 : picker.offsetWidth + (picker.previousElementSibling?.classList.contains('plan-tab-add') ? 10 : 4));
    const last = list.lastElementChild;
    picker.hidden = !clipped && last.offsetLeft + last.offsetWidth <= available;
    reveal(list.querySelector('[aria-selected=true]').parentElement);
  }
  new ResizeObserver(layout).observe(list);
  document.fonts.ready.then(layout);

  const groupOrderingEnabled = () => isBetaOn(PLAN_TABS_BETA) || hasPlanTabs();
  const otherTabs = () => planTabs().filter((tab) => tab.id !== activePlanTab());
  let heldGroup, dropCard;

  function clearGroupDrop() {
    dropCard?.classList.remove('plan-group-drop-before', 'plan-group-drop-after');
    dropCard = null;
  }

  function moveWithinTab(groupId, anchor, after) {
    try {
      assertEditable();
      if (reorderPlanGroup(groupId, anchor, after)) status.textContent = 'Group order updated.';
    } catch (error) { status.textContent = error.message; }
  }

  function addGroupDropTarget(card, group) {
    const canDrop = (event) => heldGroup && heldGroup.id !== group.id && heldGroup.revision === planViewRevision() &&
      event.dataTransfer.types.includes(DRAG_TYPE);
    const isAfter = (event) => {
      const box = card.getBoundingClientRect();
      return event.clientY >= box.top + box.height / 2;
    };
    card.addEventListener('dragover', (event) => {
      if (!canDrop(event)) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'move';
      clearGroupDrop();
      dropCard = card;
      card.classList.add(isAfter(event) ? 'plan-group-drop-after' : 'plan-group-drop-before');
    });
    card.addEventListener('dragleave', (event) => {
      if (dropCard === card && !card.contains(event.relatedTarget)) clearGroupDrop();
    });
    card.addEventListener('drop', (event) => {
      if (!canDrop(event)) return;
      event.preventDefault();
      clearGroupDrop();
      moveWithinTab(heldGroup.id, group.id, isAfter(event));
    });
  }
  function moveMenu(group) {
    const revision = planViewRevision();
    if (!groupOrderingEnabled()) return [];
    const groups = visiblePlanGroups();
    const index = groups.findIndex((entry) => entry.id === group.id);
    const reorder = (target, after) => () => {
      if (target && revision === planViewRevision()) moveWithinTab(group.id, target.id, after);
    };
    return [
      { label: 'Move group up', disabled: index <= 0, action: reorder(groups[index - 1], false) },
      { label: 'Move group down', disabled: index < 0 || index >= groups.length - 1, action: reorder(groups[index + 1], true) },
      ...otherTabs().map((tab) => ({ label: 'Move to tab: ' + tab.name, action: () => {
        if (revision === planViewRevision()) move(group.id, tab.id);
      } })),
    ];
  }

  subscribe((event) => {
    if (event.type !== 'state:load') return;
    clearGroupDrop();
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
  return { moveMenu, addHandle(row, group, card) {
    if (!groupOrderingEnabled()) return;
    addGroupDropTarget(card, group);
    const handle = button('⠿', (event) => {
      event.stopPropagation();
      const box = handle.getBoundingClientRect();
      openContextMenu(box.left, box.bottom, moveMenu(group));
    });
    handle.className = 'plan-tab-drag';
    handle.title = 'Drag to reorder this group or move it to another tab';
    handle.setAttribute('aria-label', 'Move group: ' + group.label);
    handle.draggable = true;
    handle.addEventListener('dragstart', (event) => {
      event.stopPropagation();
      heldGroup = { id: group.id, revision: planViewRevision() };
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData(DRAG_TYPE, JSON.stringify({ groupId: heldGroup.id, revision: heldGroup.revision }));
    });
    handle.addEventListener('dragend', () => { heldGroup = null; clearGroupDrop(); });
    row.append(handle);
  } };
}
