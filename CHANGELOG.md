# Loadnado changelog

## Unreleased

- Added a separate, invitation-only preview for testing interface changes. It uses its own browser storage and starts with file autosync off. The public planner's save settings are unchanged.
- Added the opt-in Custom intake profiles beta for reusable packing-list and text-manifest formats, with tag and text editors, local previews, and profile export.

- Added an in-window Changelog accessible from the starting screen and the planner.
- Documented trailer and pallet Auto-pack options in the public README.
- Clarified when a plan is saved in the browser versus written to a linked file, and protected linked files from overwriting changes made elsewhere.
- Added date and time options for naming new plan files and downloads.
- Hardened plan imports, optional AI parsing, and diagnostic exports.
- Opened the planner directly for first-time visitors instead of showing an empty file chooser.
- Added in-planner public feedback with a preview and optional technical diagnostics.

## 0.1.0 — Public source edition

- Published the browser planner and desktop source under AGPL-3.0-only.
- Included manual and automatic packing; 2D editing and a rotatable 3D view; trailer, pallet, and carton workflows; and step-by-step undo and redo.
- Added public documentation for structured paste, Excel and CSV import, optional AI assistance, local plan files, printable reports, and Excel exports.
