// ui/drop-tip.js — the tooltip that rides beside the cursor while a piece is aimed. It says WHY a
// drop is refused, in red. Deliberately dumb, like ui/hold-hud.js: it shows the text it is handed,
// where it is handed it; render/canvas2d.js owns when and what.
//
// OWNED, because several plans run their move handlers on the same pointer event (multi-plan drags):
// the plan the cursor just left hides its tip once, on the way out, and must not hide the tip the
// newly entered plan has just shown. A hide names its owner and is ignored if it isn't the current
// one; a hide with no owner (the drag ended) always wins.

let el = null;     // the stack: one bubble per line, riding the cursor together
let owner = null;

function ensure() {
  if (el) return el;
  el = document.createElement('div');
  el.className = 'dt-tips';
  el.setAttribute('role', 'status');
  el.hidden = true;
  document.body.appendChild(el);
  return el;
}

/** Show `text` for `who`, beside the cursor at (x, y) — or, with no coordinates, where it already is
 *  (a W/S step changes the verdict without moving the pointer). `text` may be a LIST: every reason a
 *  drop is refused gets its own bubble, stacked, rather than the first one and a "+2 more" — the
 *  operator should not have to fix one problem to discover the next. `tone` 'bad' | 'warn' | 'ok'. */
export function showTip(who, text, { tone = 'bad', x, y } = {}) {
  const lines = (Array.isArray(text) ? text : [text]).filter(Boolean);
  if (!lines.length) { hideTip(who); return; }
  const box = ensure();
  owner = who;
  box.replaceChildren(...lines.map((t) => {
    const b = document.createElement('div');
    b.className = `dt-tip dt-${tone}`;
    b.textContent = t;
    return b;
  }));
  box.hidden = false;
  if (Number.isFinite(x) && Number.isFinite(y)) {
    // Down-right of the cursor, flipped at the window edge so the stack never runs off-screen.
    const gap = 16, w = box.offsetWidth, h = box.offsetHeight;
    let left = x + gap, top = y + gap + 4;
    if (left + w > window.innerWidth - 8) left = x - gap - w;
    if (top + h > window.innerHeight - 8) top = y - gap - h;
    box.style.left = `${Math.max(8, left)}px`;
    box.style.top = `${Math.max(8, top)}px`;
  }
}

/** Hide the tip — only if `who` owns it, or unconditionally with no `who`. */
export function hideTip(who) {
  if (!el || (who != null && who !== owner)) return;
  el.hidden = true;
  owner = null;
}
