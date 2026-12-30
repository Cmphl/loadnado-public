// Folder reordering is a pointer gesture, separate from the native cargo drop targets.
export function mountTabReorder(list, onMove) {
  const marker = document.createElement('span');
  marker.className = 'plan-tab-marker';
  marker.hidden = true;
  list.after(marker);
  let drag, frame, suppressClick = false;

  function position() {
    const { x, y, from, ghost } = drag;
    const box = list.getBoundingClientRect();
    ghost.style.left = (x - drag.dx) + 'px';
    ghost.style.top = (y - drag.dy - 16) + 'px';
    const inside = y >= box.top - 28 && y <= box.bottom + 28 &&
      x >= box.left - 16 && x <= box.right + 16;
    const rects = Array.from(list.children, el => el.getBoundingClientRect());
    let slot = rects.findIndex(r => x < r.left + r.width / 2);
    if (slot < 0) slot = rects.length;
    drag.to = inside ? slot - Number(slot > from) : from;
    marker.hidden = drag.to === from;
    const edge = slot === 0 ? rects[0].left + 5 : slot === rects.length
      ? rects.at(-1).right - 5 : (rects[slot - 1].right + rects[slot].left) / 2;
    marker.style.left = (Math.max(box.left, Math.min(edge, box.right)) - list.parentElement.getBoundingClientRect().left) + 'px';

    // Keep scrolling even if the pointer pauses near an edge.
    const previous = list.scrollLeft;
    if (inside && x < box.left + 20) list.scrollLeft -= 5;
    if (inside && x > box.right - 20) list.scrollLeft += 5;
    if (previous !== list.scrollLeft) frame = requestAnimationFrame(position);
  }

  function finish(commit = false) {
    if (!drag) return;
    const { control, pointer, ghost, from, to } = drag;
    drag = null;
    cancelAnimationFrame(frame);
    if (control.hasPointerCapture(pointer)) control.releasePointerCapture(pointer);
    if (!ghost) return;
    ghost.remove();
    marker.hidden = true;
    list.classList.remove('reordering');
    control.parentElement.classList.remove('moving');
    if (commit && from !== to) onMove(from, to);
  }

  list.addEventListener('pointerdown', e => {
    if (!e.isPrimary || e.button !== 0 || drag) return;
    suppressClick = false;
    const control = e.target.closest('[role=tab]');
    if (!control || list.children.length < 2) return;
    const box = control.getBoundingClientRect();
    const from = Array.from(list.children).indexOf(control.parentElement);
    drag = { control, from, to: from, pointer: e.pointerId, startX: e.clientX, startY: e.clientY,
      dx: e.clientX - box.left, dy: e.clientY - box.top };
    control.setPointerCapture(e.pointerId);
  });
  list.addEventListener('pointermove', e => {
    if (drag?.pointer !== e.pointerId) return;
    drag.x = e.clientX;
    drag.y = e.clientY;
    if (!drag.ghost) {
      if (Math.hypot(drag.x - drag.startX, drag.y - drag.startY) < 5) return;
      suppressClick = true;
      const folder = drag.control.parentElement;
      const ghost = drag.ghost = folder.cloneNode(true);
      ghost.classList.add('plan-tab-ghost');
      ghost.style.width = folder.offsetWidth + 'px';
      ghost.inert = true;
      ghost.setAttribute('aria-hidden', 'true');
      document.body.append(ghost);
      folder.classList.add('moving');
      list.classList.add('reordering');
    }
    cancelAnimationFrame(frame);
    position();
  });
  list.addEventListener('click', e => {
    if (suppressClick && e.detail) { e.preventDefault(); e.stopPropagation(); }
  }, true);
  list.addEventListener('pointerup', e => { if (drag?.pointer === e.pointerId) finish(true); });
  for (const type of ['pointercancel', 'lostpointercapture']) {
    list.addEventListener(type, e => { if (drag?.pointer === e.pointerId) finish(); });
  }
  window.addEventListener('blur', () => finish());
  window.addEventListener('keydown', e => {
    if (drag && e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); finish(); }
  }, true);
  return () => finish();
}
