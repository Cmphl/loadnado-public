// ui/pictograms.js — language-independent rule icons for the crew report. Plain inline SVG strings
// (24×24, stroke follows currentColor) so they print crisply in light mode and need no assets. The
// crew report shows these instead of English words; a one-time legend names them bilingually.

const svg = (body) => `<svg class="pg" viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;

/** Stacking allowed — boxes may rest on this piece (up-arrow over stacked boxes). */
export const icoStackOK = () => svg('<rect x="5" y="14" width="14" height="6" rx="1"/><rect x="7" y="8" width="10" height="5" rx="1"/><path d="M12 6.5V2.5M12 2.5l-2 2M12 2.5l2 2"/>');

/** Do NOT stack — nothing may go on top (boxes with a slash through the top). */
export const icoNoStack = () => svg('<rect x="5" y="15" width="14" height="5" rx="1"/><path d="M4 4l16 16" stroke-width="2.2"/><path d="M8 11h8" opacity="0"/><path d="M7 12.5l5-5 5 5" opacity=".5"/>');

/** Weight — a scale weight; the number is printed beside it by the caller. */
export const icoWeight = () => svg('<path d="M8 8h8l1.6 11a1 1 0 0 1-1 1.1H7.4a1 1 0 0 1-1-1.1L8 8Z"/><circle cx="12" cy="6" r="2.3"/>');

/** This way up — package up-arrows; shown when a piece must stay upright / is tipped. */
export const icoThisWayUp = () => svg('<path d="M8 21V8M8 8L5 11M8 8l3 3"/><path d="M16 21V8M16 8l-3 3M16 8l3 3"/><path d="M4 4h16" stroke-width="2.2"/>');

/** Tipped-on-its-side marker (a rotated package). */
export const icoTipped = () => svg('<rect x="4" y="7" width="16" height="10" rx="1"/><path d="M21 12h3M20 9l3-1M20 15l3 1" transform="translate(-3)"/><path d="M9 12h6M12 9l3 3-3 3"/>');
