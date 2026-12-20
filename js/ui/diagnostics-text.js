// ui/diagnostics-text.js — what the user is told about a diagnostics file, in ONE place. The crash
// notice, the Ctrl/Cmd+Shift+D export and the Shortcuts list all read these, so the warning about
// what the file holds cannot be worded one way on one surface and dropped on another.
// No imports: hotkeys.js reads this too, and must not pull the plan state in to get a sentence.

/** What the redacted diagnostics file contains. */
export const DIAG_CONTENTS = 'The report includes the app version and summary counts, not the load plan. Review it before sharing.';

/** Where to report an issue; never send diagnostics automatically. */
export const SUPPORT_CONTACT = 'Report bugs or suggestions in Loadnado’s GitHub Issues.';
