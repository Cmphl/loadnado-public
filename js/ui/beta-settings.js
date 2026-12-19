// ui/beta-settings.js — the "Beta features" section of the header ⚙ Settings popup. Rendered
// entirely from ui/beta.js's registry, so shipping the next flag is one entry in that list and
// nothing here changes.

import { BETA_FEATURES, isBetaOn, setBeta } from './beta.js';

export function mountBetaSettings(root) {
  function render() {
    root.innerHTML = `
      <h4 class="set-sub">Beta features</h4>
      <p class="eq-set-note">Unfinished work you can switch on early. These stay off by default, live
        in this browser only, and never travel in a saved plan. Cargo you already entered with a beta
        feature keeps working with the switch off — you just can't add more of it.</p>
      <div class="beta-rows">
        ${BETA_FEATURES.map((f) => `
          <div class="beta-row" data-id="${f.id}">
            <label class="beta-lbl"><input type="checkbox" class="beta-chk"${isBetaOn(f.id) ? ' checked' : ''}> ${f.label}</label>
            <p class="beta-note">${f.note}</p>
          </div>`).join('')}
      </div>`;
    root.querySelectorAll('.beta-chk').forEach((chk) => {
      chk.addEventListener('change', () => setBeta(chk.closest('.beta-row').dataset.id, chk.checked));
    });
  }
  render();
}
