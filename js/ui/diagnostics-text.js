// ui/diagnostics-text.js — what the user is told about a diagnostics file, in ONE place. The crash
// notice, the Ctrl/Cmd+Shift+D export and the Shortcuts list all read these, so the warning about
// what the file holds cannot be worded one way on one surface and dropped on another.
// No imports: hotkeys.js reads this too, and must not pull the plan state in to get a sentence.

/** What a diagnostics file contains, said plainly — it is the whole plan, not a log. */
export const DIAG_CONTENTS = 'The file contains your full plan, including customer and shipment details.';

/** Where the file goes. TBD until a support route exists; never a personal address. */
export const SUPPORT_CONTACT = 'Support contact: TBD';
