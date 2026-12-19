// ui/equipment-settings.js — editable per-equipment gross weight limit table, in the header ⚙
// Settings popup. Lets a fleet operator match Loadnado's payload caps to their real equipment
// without editing code. Overrides persist in this browser (core/equipment.js) and only affect
// NEW trucks added from here on — a truck already on the plan keeps the limit it was built with.

import { EQUIPMENT, effectiveGross, setGrossOverride, hasGrossOverride } from '../core/equipment.js';
import { session, onSession } from './session.js';
import { fromCanonWeight, toCanonWeight, formatWeight } from '../core/units.js';

export function mountEquipmentSettings(root) {
  function render() {
    const wu = session.weightUnit;
    root.innerHTML = `
      <h4 class="set-sub">Equipment weight limits</h4>
      <p class="eq-set-note">Gross weight (cargo payload) limit per equipment type. Applies to trucks you add from here on — not ones already on the plan.</p>
      <div class="eq-set-rows">
        ${EQUIPMENT.map((e) => `
          <div class="eq-set-row" data-id="${e.id}">
            <span class="eq-set-label">${e.label}</span>
            <input type="number" class="eq-set-input" min="1" step="1" value="${Math.round(fromCanonWeight(effectiveGross(e.id), wu))}">
            <span class="eq-set-unit">${wu}</span>
            <button type="button" class="eq-set-reset" title="Reset to the built-in default (${formatWeight(e.gross, wu)})"${hasGrossOverride(e.id) ? '' : ' disabled'}>Reset</button>
          </div>`).join('')}
      </div>`;
    root.querySelectorAll('.eq-set-input').forEach((inp) => {
      inp.addEventListener('change', () => {
        const id = inp.closest('.eq-set-row').dataset.id;
        const v = parseFloat(inp.value);
        setGrossOverride(id, Number.isFinite(v) && v > 0 ? toCanonWeight(v, session.weightUnit) : null);
        render();
      });
    });
    root.querySelectorAll('.eq-set-reset').forEach((btn) => {
      btn.addEventListener('click', () => {
        setGrossOverride(btn.closest('.eq-set-row').dataset.id, null);
        render();
      });
    });
  }
  render();
  onSession((evt) => { if (evt.type === 'units:change') render(); });
}
