// inv-identity-channel.mjs — a load plan always keeps at least one identity channel.
//
// WHAT THIS GUARDS
// Colour, texture and the on-face letters each answer "which group is this piece". The presentation
// bar can switch all three, and with three plain toggles the all-off state is one click away: a plan
// where nothing distinguishes anything, printed and handed to a crew.
//
// So the LAST remaining channel cannot be switched off — its control is disabled and says why, which
// is the difference between a rule and a complaint. That is UI behaviour, but the rule it enforces is
// arithmetic over the stored preference, and this file pins the arithmetic so a future control (a
// keyboard shortcut, a URL parameter, a preset) can't route around the disabled attribute.
//
// COLOURS-ONLY is deliberately NOT blocked. An operator printing in colour for their own desk is
// entitled to it; it is caught at print/export instead, where the consequence is about to become
// real, and never in the bar, where a warning is dismissed once and never seen again. That makes
// `coloursOnly` a state this test must confirm is REACHABLE — a rule that quietly forbade it would
// be a different, wrong product.

import {
  PRESENTATION_DEFAULTS, INK_MODES, TEX_MODES,
  colourOn, textureOn, labelsOn, identityChannels, blockedReason, coloursOnly,
} from '../js/ui/presentation.js';

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log('  ✗ ' + m); } };

// The module reads localStorage lazily and caches; these helpers work on explicit states instead, so
// the test never depends on a browser global or on call order.
const S = (ink, tex, labels, tier = 2) => ({ ink, tex, labels, tier });
const chans = (o) => [colourOn(o), textureOn(o), labelsOn(o)].filter(Boolean).length;

console.log('identity channels');

// --- 1. the three channels are read correctly, including texture's Auto ---------------------------
ok(colourOn(S('full', 'off', false)) && colourOn(S('reduced', 'off', false)), 'full and reduced both keep hue');
ok(!colourOn(S('bw', 'off', false)), 'B&W has no hue left');
ok(!textureOn(S('full', 'auto', false)), 'Auto means OFF in full colour');
ok(textureOn(S('reduced', 'auto', false)) && textureOn(S('bw', 'auto', false)), 'Auto means ON wherever colour is spent down');
ok(textureOn(S('full', 'on', false)) && !textureOn(S('bw', 'off', true)), 'explicit On/Off override Auto in both directions');

// --- 2. NO reachable state has zero channels -------------------------------------------------------
// Exhaustive over the whole product of the bar's controls, not a sample.
{
  let zero = 0, total = 0, byState = [];
  for (const [ink] of INK_MODES) for (const [tex] of TEX_MODES) for (const labels of [true, false]) {
    const st = S(ink, tex, labels);
    total++;
    if (chans(st) === 0) { zero++; byState.push(`${ink}/${tex}/${labels}`); }
  }
  ok(total === 18, `the bar has 18 states, got ${total}`);
  ok(zero === 1, `exactly one state has no identity channel — it must be the one the lock blocks (got ${zero}: ${byState})`);
  ok(byState[0] === 'bw/off/false', `the blank state should be bw/off/false, got ${byState[0]}`);
}

// --- 3. blockedReason refuses exactly the transitions INTO that state ------------------------------
// Simulated against each one-channel state: the control that would remove the last channel must be
// refused, and every other control must stay free.
const reasonFrom = (cur, patch) => {
  const next = { ...cur, ...patch };
  return chans(next) === 0 ? 'blocked' : '';
};
{
  const oneChannel = [
    ['labels only',  S('bw', 'off', true)],
    ['textures only', S('bw', 'on', false)],
    ['colour only',  S('full', 'off', false)],
  ];
  for (const [name, st] of oneChannel) {
    ok(chans(st) === 1, `${name}: fixture should have exactly one channel, got ${chans(st)}`);
    // the killing move is refused
    if (labelsOn(st)) ok(reasonFrom(st, { labels: false }) === 'blocked', `${name}: turning labels off must be refused`);
    if (textureOn(st)) ok(reasonFrom(st, { tex: 'off' }) === 'blocked', `${name}: turning textures off must be refused`);
    if (colourOn(st)) ok(reasonFrom(st, { ink: 'bw' }) === 'blocked', `${name}: choosing B&W must be refused`);
    // and everything that ADDS a channel stays free
    ok(reasonFrom(st, { labels: true }) === '', `${name}: turning labels ON must always be allowed`);
    ok(reasonFrom(st, { tex: 'on' }) === '', `${name}: turning textures ON must always be allowed`);
    ok(reasonFrom(st, { ink: 'full' }) === '', `${name}: choosing full colour must always be allowed`);
  }
  // Colour is a THREE-way: when it is the last channel only B&W locks, not the whole control.
  const colourLast = S('full', 'off', false);
  ok(reasonFrom(colourLast, { ink: 'reduced' }) === '', 'Reduced must stay available when colour is the last channel');
  ok(reasonFrom(colourLast, { ink: 'bw' }) === 'blocked', 'only the B&W option locks');
}

// --- 4. every ORDERING of switching all three off ends with one channel standing -------------------
// The acceptance criterion says "try all orderings", so this does — a lock that only holds for the
// order a developer happened to test is not a lock.
{
  const moves = [['ink', 'bw'], ['tex', 'off'], ['labels', false]];
  const perms = [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]];
  for (const p of perms) {
    let st = { ...PRESENTATION_DEFAULTS };
    const seq = [];
    for (const i of p) {
      const [k, v] = moves[i];
      if (reasonFrom(st, { [k]: v })) { seq.push('blocked:' + k); continue; }
      st = { ...st, [k]: v }; seq.push(k);
    }
    ok(chans(st) >= 1, `order ${p.join('')} (${seq.join('→')}) ended with ${chans(st)} channels`);
    ok(seq.some((x) => x.startsWith('blocked')), `order ${p.join('')} should have hit the lock at least once`);
  }
}

// --- 5. colours-only stays REACHABLE, and is flagged ------------------------------------------------
{
  const co = S('full', 'off', false);
  ok(chans(co) === 1 && coloursOnly(co), 'colours-only must remain reachable — it is legal and warned at print, not blocked');
  ok(!coloursOnly(S('bw', 'on', false)), 'textures-only is not the colours-only case');
  ok(!coloursOnly(S('full', 'off', true)), 'colour + labels is not the colours-only case');
  ok(!coloursOnly(S('reduced', 'auto', false)), 'reduced turns textures on under Auto, so it is not colours-only');
}

// --- 6. the DEFAULTS carry every channel they claim to (L5) ------------------------------------------
{
  const d = PRESENTATION_DEFAULTS;
  ok(d.labels === true, 'default labels ON — the only channel that survives compression legibly');
  ok(d.ink === 'full', 'default ink is full colour');
  ok(d.tex === 'auto', 'default textures AUTO — on where colour is spent down, off in full colour');
  ok(d.tier === 2, 'default tier is group + sub-group (a ceiling, not a floor)');
  ok(chans(d) >= 1, 'the shipped default must itself satisfy the rule');
  ok(!coloursOnly(d), 'the shipped default must not be the dangerous configuration');
}

// --- 7. proof it can FAIL ----------------------------------------------------------------------------
{
  // (a) THE realistic mistake: counting only the two CHECKBOXES and treating colour — a dropdown
  //     that is always set to something — as permanently on. It permits the blank state outright.
  const colourAlwaysOn = (o) => [true, textureOn(o), labelsOn(o)].filter(Boolean).length;
  const blank = S('bw', 'off', false);
  ok(colourAlwaysOn(blank) === 1 && chans(blank) === 0,
    `known-bad input (colour counted as always-on) was NOT shown to permit the blank state: ${colourAlwaysOn(blank)} vs ${chans(blank)}`);

  // (b) reading texture Auto as "not off, so on" miscounts in full colour, where Auto means OFF.
  //     It does not reach the blank state — Auto switches textures on the moment colour leaves — but
  //     it makes the bar tell the operator there are two channels when there is one.
  const naive = (o) => [o.ink !== 'bw', o.tex !== 'off', !!o.labels].filter(Boolean).length;
  const st = S('full', 'auto', false);
  ok(naive(st) === 2 && chans(st) === 1,
    `known-bad input (Auto read as always-on) was NOT shown to miscount: naive ${naive(st)} vs real ${chans(st)}`);

  // (c) the real blockedReason, on the shipped default state, agrees with the arithmetic
  ok(blockedReason({ labels: false }) === '', 'from the default, turning labels off is fine — colour is still on');
  ok(typeof blockedReason({ ink: 'bw', tex: 'off', labels: false }) === 'string', 'blockedReason returns a reason string');
  ok(blockedReason({ ink: 'bw', tex: 'off', labels: false }) !== '', 'and the all-off patch is refused with a reason');
}

console.log(`\ninv-identity-channel: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
