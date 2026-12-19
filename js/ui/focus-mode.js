// ui/focus-mode.js — REUSABLE high-stakes-edit shell (first used by recolor, deliberately generic).
// The pattern: while a focused editor is open, (1) the caller focuses the relevant target (auto-expand
// + dim the rest — wired via onEnter/onExit so this shell stays decoupled from the Groups list), (2) a
// scrim sits over the app, and (3) EXIT IS EXPLICIT ONLY — two deliberate verbs, no click-away and no
// Esc, so the edit can never be dismissed by accident. Not coupled to recolor: any bulk editor can call
// openFocusEditor({ title, build, onApply, onDiscard, onEnter, onExit }).

let openShell = null;

/**
 * @param {{title:string, subtitle?:string, badge?:HTMLElement|null,
 *          build:(body:HTMLElement)=>void, onApply:()=>void, onDiscard?:()=>void,
 *          onEnter?:()=>void, onExit?:()=>void, applyLabel?:string, discardLabel?:string}} cfg
 * @returns {{close:()=>void, setBadge:(el:HTMLElement|null)=>void}}
 */
export function openFocusEditor(cfg) {
  closeFocusEditor(); // one at a time
  cfg.onEnter?.();

  const back = document.createElement('div');
  back.className = 'fm-back';
  // NO click-away: swallow backdrop clicks so a stray click can't discard the edit.
  back.addEventListener('mousedown', (e) => { if (e.target === back) e.stopPropagation(); });

  const card = document.createElement('div');
  card.className = 'fm-card';
  const head = document.createElement('div'); head.className = 'fm-head';
  head.innerHTML = `<div class="fm-titles"><div class="fm-title"></div>${cfg.subtitle ? '<div class="fm-sub"></div>' : ''}</div>`;
  head.querySelector('.fm-title').textContent = cfg.title || 'Edit';
  if (cfg.subtitle) head.querySelector('.fm-sub').textContent = cfg.subtitle;
  const badgeSlot = document.createElement('div'); badgeSlot.className = 'fm-badge-slot';
  if (cfg.badge) badgeSlot.appendChild(cfg.badge);
  head.appendChild(badgeSlot);

  const body = document.createElement('div'); body.className = 'fm-body';

  const foot = document.createElement('div'); foot.className = 'fm-foot';
  const discard = document.createElement('button'); discard.type = 'button'; discard.className = 'fm-btn fm-discard';
  discard.textContent = cfg.discardLabel || 'Discard changes and close';
  const apply = document.createElement('button'); apply.type = 'button'; apply.className = 'fm-btn fm-apply';
  apply.textContent = cfg.applyLabel || 'Apply and close';
  foot.append(discard, apply);

  card.append(head, body, foot);
  back.appendChild(card);
  document.body.appendChild(back);

  const shell = {
    close() {
      if (openShell !== shell) return;
      back.remove();
      openShell = null;
      cfg.onExit?.();
    },
    setBadge(el) { badgeSlot.innerHTML = ''; if (el) badgeSlot.appendChild(el); },
    body,
  };
  openShell = shell;

  discard.addEventListener('click', () => { cfg.onDiscard?.(); shell.close(); });
  apply.addEventListener('click', () => { cfg.onApply?.(); shell.close(); });

  cfg.build?.(body);
  return shell;
}

export function closeFocusEditor() { openShell?.close(); }
