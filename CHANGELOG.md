# Loadnado changelog

## 0.11 — December 29, 2026

### New in Beta features

- Open File → Settings → Beta features to try Group tabs or Custom intake profiles. Both start off and can be enabled separately.
- Group tabs keep separate groups, staging areas, equipment and loads in one file. Drag a group to another tab or use Move to tab. Unload placed pieces first.
- Save includes every tab. Older versions without tab support cannot open tabbed plans. Keep a copy before converting a plan you share. Turning off the beta still lets you see existing tabs.
- Custom intake profiles let you reuse a packing list or text manifest format. Map fields with Tags or Text, preview the result, then save the profile in your browser or export it to share.
- Choose a saved profile beside Parse paste to go straight to cargo review. Choose Standard for ordinary tables. Profile parsing runs locally without an AI key.

### Easier editing and navigation

- Folder tabs now sit on the Groups panel instead of taking space above the loading floor. The open tab connects to the panel, inactive tabs are shaded gray, and a picker helps you reach tabs that do not fit.
- Click + beside the last tab and type its name in place. Press Enter or click the checkmark to create it, or Escape to cancel. Hover over a tab for the rename pencil, or press F2.
- Drag tabs to reorder them or use Shift + Left/Right. The active load stays selected, and the order survives saving and reopening. Undo and redo also cover tab moves.
- The Import profiles editor now groups defaults together, makes selected fields and text rules easier to read, and keeps primary actions visible. Find secondary actions under Manage.

### Saving, startup and feedback

- The planner distinguishes browser recovery from saving to a file. It checks for outside changes before overwriting a linked file. New filenames can include the date and time.
- First-time visitors now start in the planner. Open Changelog from the start screen or planner. The public README explains trailer and pallet Auto-pack options.
- Added checks for imported plans, optional AI parsing and diagnostic exports. Preview feedback and choose whether to include diagnostics before sharing it publicly.
- The invitation-only preview has separate browser storage and starts with file autosync off. This does not change save settings on the public site.

## 0.1.0 — Public source edition

- Published the browser planner and desktop source under AGPL-3.0-only.
- Included manual and automatic packing; 2D editing and a rotatable 3D view; trailer, pallet, and carton workflows; and step-by-step undo and redo.
- Added public documentation for structured paste, Excel and CSV import, optional AI assistance, local plan files, printable reports, and Excel exports.
