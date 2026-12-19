// render/balance-bar.js — a compact longitudinal load-balance strip drawn under the 2D
// pane. Top band = CURRENT distribution (bar height = weight there), coloured by the load
// on the governing AXLE relative to its limit: green under ~70%, amber approaching the
// limit, red when that axle is OVER. Bottom band = IDEAL (even) balance with the target
// centre marked. A tick shows the load's actual centre of gravity vs the ideal.

import { state, subscribe, manifestForTruck } from '../core/state.js';
import { lengthProfile, centerOfGravity, axleLoads } from '../core/weights.js';

const PADX = 2;
const rgb = (a) => `rgb(${a[0]},${a[1]},${a[2]})`;
const mix = (a, b, t) => `rgb(${Math.round(a[0] + (b[0] - a[0]) * t)},${Math.round(a[1] + (b[1] - a[1]) * t)},${Math.round(a[2] + (b[2] - a[2]) * t)})`;
const GREEN = [46, 138, 76], AMBER = [230, 168, 40], RED = [201, 55, 45];
// axle load ÷ limit → colour: green well under, amber near the limit, red at/over it.
function heat(r) {
  if (r >= 1) return rgb(RED);
  if (r >= 0.9) return mix(AMBER, RED, (r - 0.9) / 0.1);
  if (r >= 0.7) return mix(GREEN, AMBER, (r - 0.7) / 0.2);
  return rgb(GREEN);
}
// Governing axle's load ratio for a point at length x (nearest axle group; gross as fallback).
function axleRatioAt(x, ax, sups) {
  if (sups.length) {
    let best = sups[0];
    for (const s of sups) if (Math.abs(x - s.x) < Math.abs(x - best.x)) best = s;
    return best.limit ? best.load / best.limit : 0;
  }
  return ax.grossLimit ? ax.gross / ax.grossLimit : 0;
}

export function mountBalanceBar(canvas, { getTruckId }) {
  const ctx = canvas.getContext('2d');
  const truck = () => { const id = getTruckId(); return id ? state.trucks.get(id) : null; };

  function fit() {
    const dpr = window.devicePixelRatio || 1;
    const cw = canvas.clientWidth || canvas.width, ch = canvas.clientHeight || canvas.height;
    const bw = Math.max(1, Math.round(cw * dpr)), bh = Math.max(1, Math.round(ch * dpr));
    if (canvas.width !== bw || canvas.height !== bh) { canvas.width = bw; canvas.height = bh; }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { cw, ch };
  }

  function draw() {
    const { cw, ch } = fit();
    ctx.clearRect(0, 0, cw, ch);
    const t = truck(); if (!t) return;
    const W = cw - 2 * PADX, x0 = PADX;
    const rows = manifestForTruck(t.id);
    const prof = lengthProfile(t, rows, Math.max(12, Math.round(W / 14)));
    const cog = centerOfGravity(t, rows);
    const ax = axleLoads(t, rows);
    const sups = (ax.supports || []).filter((s) => s.limit != null);
    const overAxle = sups.some((s) => s.load > s.limit) || (ax.grossLimit != null && ax.gross > ax.grossLimit);

    ctx.font = '9px "IBM Plex Sans", system-ui'; ctx.textBaseline = 'middle'; ctx.textAlign = 'left';
    ctx.fillStyle = '#7a8595';
    const labelW = 46;
    const barX = x0 + labelW, barW = W - labelW;
    const curY = 3, curH = 16, idealY = curY + curH + 6, idealH = 10;

    ctx.fillText('Current', x0, curY + curH / 2);
    ctx.fillText('Ideal', x0, idealY + idealH / 2);

    // --- current distribution: bar height = weight there, colour = governing axle ratio ---
    const n = prof.bins.length, seg = barW / n;
    ctx.fillStyle = '#eef1f5'; ctx.fillRect(barX, curY, barW, curH); // empty-deck backdrop
    for (let i = 0; i < n; i++) {
      if (prof.bins[i] <= 0) continue;
      const ratio = axleRatioAt((i + 0.5) * prof.binW, ax, sups);
      const h = prof.max > 0 ? (prof.bins[i] / prof.max) * (curH - 2) : 0;
      ctx.fillStyle = heat(ratio);
      ctx.fillRect(barX + i * seg, curY + curH - h - 1, Math.ceil(seg) + 0.5, h);
      if (ratio >= 1) { ctx.strokeStyle = '#8f1f19'; ctx.lineWidth = 1; ctx.strokeRect(barX + i * seg + 0.5, curY + curH - h - 1.5, seg - 1, h + 1); }
    }
    const hot = overAxle;
    ctx.strokeStyle = '#c2cad4'; ctx.lineWidth = 1; ctx.strokeRect(barX + 0.5, curY + 0.5, barW - 1, curH - 1);

    // --- ideal (even) band ---
    const grad = ctx.createLinearGradient(barX, 0, barX + barW, 0);
    grad.addColorStop(0, 'rgba(46,138,76,0.55)'); grad.addColorStop(0.5, 'rgba(46,138,76,0.8)'); grad.addColorStop(1, 'rgba(46,138,76,0.55)');
    ctx.fillStyle = grad; ctx.fillRect(barX, idealY, barW, idealH);
    ctx.strokeStyle = '#c2cad4'; ctx.strokeRect(barX + 0.5, idealY + 0.5, barW - 1, idealH - 1);

    const tick = (frac, y, h, color) => {
      const x = barX + Math.max(0, Math.min(1, frac)) * barW;
      ctx.strokeStyle = 'rgba(255,255,255,0.9)'; ctx.lineWidth = 3; ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x, y + h); ctx.stroke();
      ctx.strokeStyle = color; ctx.lineWidth = 1.5; ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x, y + h); ctx.stroke();
    };
    tick(prof.ideal / t.l, idealY - 1, idealH + 2, '#1f7a44');           // ideal centre
    if (cog) tick(cog.x / t.l, curY - 1, curH + 2, hot ? '#8f1f19' : '#14324a'); // actual CoG
  }

  const unsub = subscribe((evt) => {
    if (['placement:set', 'placement:clear', 'item:update', 'truck:active', 'truck:margins', 'truck:rename', 'state:load'].includes(evt.type)) draw();
  });
  const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => draw()) : null;
  if (ro) ro.observe(canvas);
  draw();
  return { redraw: draw, destroy: () => { unsub(); if (ro) ro.disconnect(); } };
}
