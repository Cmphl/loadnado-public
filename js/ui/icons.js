// ui/icons.js — small header/action icon set. Plain inline SVG strings (24×24 viewBox, drawn at
// 16px, stroke follows currentColor) so they inherit the button's text colour, print crisply, and
// need no assets. Decorative only (aria-hidden) — the label carries the meaning. Tabler-derived.

const ico = (body) => `<svg class="pb-ico" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;

export const ICON = {
  // file-description — a page with lines (Load report)
  fileDescription: ico('<path d="M14 3v4a1 1 0 0 0 1 1h4"/><path d="M17 21H7a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h7l5 5v11a2 2 0 0 1-2 2z"/><path d="M9 13h6M9 17h4"/>'),
  // list-details — a bulleted list with a leading block (Master manifest)
  listDetails: ico('<rect x="3" y="4" width="6" height="6" rx="1"/><rect x="3" y="14" width="6" height="6" rx="1"/><path d="M13 5h8M13 9h5M13 15h8M13 19h5"/>'),
  // clipboard-list — a clipboard with rows (Crew report)
  clipboardList: ico('<path d="M9 5H7a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-2"/><rect x="9" y="3" width="6" height="4" rx="1"/><path d="M9 12h.01M13 12h3M9 16h.01M13 16h3"/>'),
  // file-spreadsheet — a page with a grid (Excel)
  fileSpreadsheet: ico('<path d="M14 3v4a1 1 0 0 0 1 1h4"/><path d="M17 21H7a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h7l5 5v11a2 2 0 0 1-2 2z"/><path d="M8 11h8v7H8z M8 14.5h8 M12 11v7"/>'),
  // folder-open — an opening folder (Open…)
  folderOpen: ico('<path d="M5 19l2.757-7.351A1 1 0 0 1 8.693 11H21a1 1 0 0 1 .958 1.287l-1.5 5A1 1 0 0 1 19.5 18H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4l3 3h7a2 2 0 0 1 2 2v1"/>'),
  // device-floppy — a diskette (Save…)
  deviceFloppy: ico('<path d="M6 4h10l4 4v10a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z"/><circle cx="12" cy="14" r="2"/><path d="M8 4v4h6V4"/>'),
  // trash (Clear)
  trash: ico('<path d="M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4h6v3"/>'),
  // plug-connected (sync live / local-only)
  plug: ico('<path d="M7 12l-1.5 1.5a3.5 3.5 0 0 0 5 5L12 17M12 7l1.5-1.5a3.5 3.5 0 0 1 5 5L17 12"/><path d="M9 15l6-6M15 3l0 3M21 9l-3 0M3 15l3 0M9 21l0-3"/>'),
  // refresh (resume sync)
  refresh: ico('<path d="M20 11a8 8 0 0 0-14-4.5L4 8"/><path d="M4 5v3h3"/><path d="M4 13a8 8 0 0 0 14 4.5L20 16"/><path d="M20 19v-3h-3"/>'),
};
