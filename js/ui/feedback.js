import { FEEDBACK_ISSUES, feedbackIssue, issueDraftLink, parsePublicFeedback } from '../core/feedback.js';
import { APP_VERSION } from '../version.js';

const ENDPOINT = '/api/feedback';

function browserFamily(userAgent) {
  if (/Edg(?:A|iOS)?\//.test(userAgent)) return 'Edge';
  if (/(?:Firefox|FxiOS)\//.test(userAgent)) return 'Firefox';
  if (/(?:Chrome|CriOS|Chromium)\//.test(userAgent)) return 'Chrome';
  if (/Safari\//.test(userAgent)) return 'Safari';
  return 'Other';
}

export function mountFeedback(dialog) {
  const form = dialog.querySelector('form');
  const fields = form.querySelector('fieldset');
  const review = form.querySelector('.feedback-review');
  const reviewButton = form.querySelector('.feedback-review-button');
  const edit = form.querySelector('.feedback-edit');
  const copy = form.querySelector('.feedback-copy');
  const post = form.querySelector('.feedback-post');
  const handoff = form.querySelector('.feedback-github');
  const result = form.querySelector('.feedback-result');
  const close = form.querySelector('.feedback-close');
  const status = form.querySelector('.feedback-status');
  let reviewed = null;
  let sending = false;

  function showEditor() {
    reviewed = null;
    review.hidden = edit.hidden = copy.hidden = post.hidden = handoff.hidden = result.hidden = true;
    fields.hidden = reviewButton.hidden = false;
    status.textContent = '';
  }

  document.addEventListener('click', (event) => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    if (!(event.target instanceof Element) || !event.target.closest('[data-feedback]')) return;
    event.preventDefault();
    if (dialog.open) return;
    showEditor();
    dialog.showModal();
  });
  close.addEventListener('click', () => dialog.close());
  edit.addEventListener('click', () => { showEditor(); form.elements.message.focus(); });
  handoff.addEventListener('click', () => { if (reviewed) reviewed.openedGitHub = true; });
  dialog.addEventListener('cancel', (event) => { if (sending) event.preventDefault(); });

  function showHandoff(issue) {
    const { url, prefilled } = issueDraftLink(issue);
    handoff.href = url;
    handoff.hidden = false;
    copy.hidden = prefilled;
    return prefilled
      ? 'Nothing has been posted yet. Continue to GitHub to review and publish the issue. GitHub may ask you to sign in.'
      : 'This draft is too long to prefill. Copy the issue text, then continue to GitHub and paste it into the issue.';
  }

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (reviewed) return;
    const values = new FormData(form);
    const payload = { public: true, message: values.get('message'), name: values.get('name') };
    if (form.elements.includeDiagnostics.checked) {
      payload.diagnostics = { version: APP_VERSION, browser: browserFamily(navigator.userAgent) };
    }
    const feedback = parsePublicFeedback(payload);
    if (!feedback) {
      status.textContent = 'Enter your feedback before continuing.';
      form.elements.message.focus();
      return;
    }

    const issue = feedbackIssue(feedback);
    reviewed = { feedback, issue };
    const draft = reviewed;
    fields.hidden = reviewButton.hidden = true;
    review.hidden = edit.hidden = false;
    review.querySelector('.feedback-issue-title').textContent = issue.title;
    review.querySelector('.feedback-issue-body').textContent = issue.body;
    review.querySelector('h3').focus();
    status.textContent = showHandoff(issue);

    if (!window.isSecureContext) return;
    try {
      const response = await fetch(ENDPOINT, { cache: 'no-store', signal: AbortSignal.timeout(4000) });
      if (response.ok && (await response.json()).available === true && dialog.open && reviewed === draft && !draft.openedGitHub &&
          document.activeElement !== handoff && document.activeElement !== copy) {
        handoff.hidden = copy.hidden = true;
        post.hidden = false;
        status.textContent = 'Posting makes this text visible to anyone on GitHub.';
      }
    } catch { /* GitHub's issue form still works when direct posting is unavailable. */ }
  });

  copy.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(reviewed.issue.body);
      status.textContent = 'Issue text copied. Continue to GitHub and paste it into the issue.';
    } catch { status.textContent = 'Could not copy automatically. Select and copy the preview text instead.'; }
  });

  post.addEventListener('click', async () => {
    if (sending || !reviewed || post.hidden) return;
    sending = post.disabled = edit.disabled = close.disabled = true;
    status.textContent = 'Posting…';
    try {
      const response = await fetch(ENDPOINT, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(reviewed.feedback),
        signal: AbortSignal.timeout(15000),
      });
      if (response.status === 429) {
        status.textContent = 'Too many submissions. Wait a minute and try again. Your draft is still here.';
        return;
      }
      if (response.status === 201) {
        const { number } = await response.json();
        if (Number.isSafeInteger(number) && number > 0) {
          result.href = `${FEEDBACK_ISSUES}/${number}`;
          result.hidden = false;
          form.reset();
          reviewed = null;
          review.hidden = edit.hidden = post.hidden = true;
          status.textContent = 'Your feedback was posted publicly.';
          return;
        }
      }
    } catch { /* preserve the draft; never retry an unconfirmed issue automatically */ } finally {
      sending = post.disabled = edit.disabled = close.disabled = false;
    }
    status.textContent = 'Could not confirm the post. Check the public tracker before retrying. Your draft is still here.';
    showHandoff(reviewed.issue);
  });
}
