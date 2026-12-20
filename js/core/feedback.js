export const FEEDBACK_REPO = 'Cmphl/loadnado-public';
export const FEEDBACK_ISSUES = `https://github.com/${FEEDBACK_REPO}/issues`;
const BROWSERS = new Set(['Firefox', 'Edge', 'Chrome', 'Safari', 'Other']);

export function parsePublicFeedback(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || raw.public !== true ||
      Object.keys(raw).some((key) => !['public', 'message', 'name', 'diagnostics'].includes(key))) return null;

  const name = raw.name ?? '', message = raw.message;
  if (typeof message !== 'string' || !message.trim() || message.length > 4000 ||
      typeof name !== 'string' || name.length > 100 || /[\r\n]/.test(name)) return null;

  const result = { public: true, message: message.trim(), name: name.trim() };
  if (Object.hasOwn(raw, 'diagnostics')) {
    const diagnostics = raw.diagnostics;
    if (!diagnostics || typeof diagnostics !== 'object' || Array.isArray(diagnostics) ||
        Object.keys(diagnostics).some((key) => !['version', 'browser'].includes(key)) ||
        typeof diagnostics.version !== 'string' || !/^\d{1,4}\.\d{1,4}\.\d{1,4}(?: Public Edition)?$/.test(diagnostics.version) ||
        !BROWSERS.has(diagnostics.browser)) return null;
    result.diagnostics = { version: diagnostics.version, browser: diagnostics.browser };
  }
  return result;
}

// User input is displayed as Markdown code, so @mentions and links aren't activated.
const asText = (value) => value.replace(/\r\n?/g, '\n').split('\n').map((line) => `    ${line}`).join('\n');

export function feedbackIssue(feedback) {
  const body = ['### Feedback', asText(feedback.message)];
  if (feedback.name) body.push('### Public name', asText(feedback.name));
  if (feedback.diagnostics) {
    body.push('### Technical diagnostics', asText(`App version: ${feedback.diagnostics.version}\nBrowser: ${feedback.diagnostics.browser}`));
  }
  return { title: 'Website feedback', body: body.join('\n\n') };
}

export function issueDraftLink(issue) {
  const base = `${FEEDBACK_ISSUES}/new`;
  const prefilled = `${base}?${new URLSearchParams(issue)}`;
  // GitHub can reject long URLs. Keep the draft in the planner for copying instead.
  return prefilled.length <= 4000 ? { url: prefilled, prefilled: true } : { url: base, prefilled: false };
}
