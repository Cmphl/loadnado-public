// File naming is a local preference, not part of the plan or its title.
const STORE = 'loadnado:save-file-name-format';
export const DEFAULT_PLAN_NAME = 'loadnado-plan';

let format = 'name';
try {
  const saved = localStorage.getItem(STORE);
  if (['name-date', 'name-date-time', 'date-name'].includes(saved)) format = saved;
} catch { /* local storage unavailable */ }

const pad = (part) => String(part).padStart(2, '0');

export function suggestedPlanFileName(planName, { copy = false, now = new Date() } = {}) {
  let base = planName.replace(/[^\w.-]+/g, '-').slice(0, 200).replace(/^\.+|\.+$/g, '') || DEFAULT_PLAN_NAME;
  // Windows reserves these names even when an extension is present.
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(base)) base = `_${base}`;

  const date = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  const time = `${pad(now.getHours())}-${pad(now.getMinutes())}-${pad(now.getSeconds())}`;
  if (format === 'name-date') base = `${base}-${date}`;
  if (format === 'name-date-time') base = `${base}-${date}_${time}`;
  if (format === 'date-name') base = `${date}-${base}`;
  return `${base}${copy ? '-copy' : ''}.json`;
}

export function mountFileNameSettings(root) {
  const select = root.querySelector('select');
  const example = root.querySelector('output');
  const render = () => { example.value = suggestedPlanFileName('Outbound load'); };
  select.value = format;
  select.addEventListener('change', () => {
    format = select.value;
    try { localStorage.setItem(STORE, format); } catch { /* keep the selection for this session */ }
    render();
  });
  render();
}
