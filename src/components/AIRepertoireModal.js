/**
 * /src/components/AIRepertoireModal.js
 *
 * Modal für AI-Repertoire-Vorschläge (A1).
 * - Aufgerufen via Button im Service-Detail-Modal.
 * - Lädt /api/ai-repertoire-suggest.php → zeigt 4 Vorschläge.
 * - Ja/Nein pro Vorschlag, am Ende "Übernehmen" → updated Service via PUT.
 */

import { logger } from '/src/core/logger.js';
import { dataService } from '/src/core/data-service.js';
import { notify } from '/src/core/notifications.js';
import { bindEscapeClose } from '/src/components/modal-manager.js';

export function showAIRepertoireModal(serviceId, onApply) {
  // Bestehendes Modal entfernen
  document.getElementById('ai-rep-overlay')?.remove();

  const overlay = document.createElement('div');
  overlay.id = 'ai-rep-overlay';
  overlay.className = 'ai-rep-overlay';
  overlay.innerHTML = `
    <div class="ai-rep-modal">
      <header class="ai-rep-header">
        <h3>✨ AI Repertoire Suggestions</h3>
        <button class="ai-rep-close" aria-label="Close">&times;</button>
      </header>
      <div class="ai-rep-body" id="ai-rep-body">
        <div class="ai-rep-loading">Claude is analyzing the readings…</div>
      </div>
      <footer class="ai-rep-footer">
        <button class="btn ghost" id="ai-rep-cancel">Cancel</button>
        <button class="btn primary" id="ai-rep-apply" disabled>Apply Accepted</button>
      </footer>
    </div>
  `;
  document.body.appendChild(overlay);

  const close = () => overlay.remove();
  overlay.querySelector('.ai-rep-close').addEventListener('click', close);
  overlay.querySelector('#ai-rep-cancel').addEventListener('click', close);
  overlay.addEventListener('click', (e) => { if (e.target === overlay) close(); });
  bindEscapeClose(overlay, close);

  fetchSuggestions(serviceId, overlay, onApply);
}

async function fetchSuggestions(serviceId, overlay, onApply) {
  const body = overlay.querySelector('#ai-rep-body');
  const applyBtn = overlay.querySelector('#ai-rep-apply');

  try {
    const resp = await fetch('/api/ai-repertoire-suggest.php', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ service_id: serviceId }),
    });
    const data = await resp.json();
    if (!resp.ok) {
      body.innerHTML = `<div class="ai-rep-error">Error: ${escape(data.error || resp.status)}</div>`;
      return;
    }

    const suggestions = data.suggestions || [];
    const accepted = new Map(); // slot → suggestion

    body.innerHTML = suggestions.map((s, i) => `
      <div class="ai-rep-suggestion" data-idx="${i}">
        <div class="ai-rep-slot-label">${slotLabel(s.slot)}</div>
        <div class="ai-rep-card">
          <div class="ai-rep-title">${escape(s.title || '?')}${s.composer ? ` — <em>${escape(s.composer)}</em>` : ''}</div>
          <div class="ai-rep-reason">${escape(s.reason || '')}</div>
          <div class="ai-rep-meta">
            ${s.last_used ? `Last used: ${escape(s.last_used)}` : 'Not recently / unknown'}
            ${s.in_library ? '' : ' · <span style="color:#dc2626">Not in library</span>'}
          </div>
          <div class="ai-rep-actions">
            <button class="btn ghost ai-rep-reject" data-idx="${i}">Reject</button>
            <button class="btn primary ai-rep-accept" data-idx="${i}" ${s.in_library ? '' : 'disabled title="Not in library — please add it first"'}>Accept</button>
          </div>
        </div>
      </div>
    `).join('') || '<div class="ai-rep-error">No suggestions received.</div>';

    body.querySelectorAll('.ai-rep-accept').forEach(btn => {
      btn.addEventListener('click', () => {
        const idx = +btn.dataset.idx;
        const s = suggestions[idx];
        accepted.set(s.slot, s);
        body.querySelector(`.ai-rep-suggestion[data-idx="${idx}"]`).classList.add('ai-rep-accepted');
        applyBtn.disabled = accepted.size === 0;
        applyBtn.textContent = `Apply ${accepted.size}`;
      });
    });
    body.querySelectorAll('.ai-rep-reject').forEach(btn => {
      btn.addEventListener('click', () => {
        const idx = +btn.dataset.idx;
        const s = suggestions[idx];
        accepted.delete(s.slot);
        body.querySelector(`.ai-rep-suggestion[data-idx="${idx}"]`).classList.remove('ai-rep-accepted');
        body.querySelector(`.ai-rep-suggestion[data-idx="${idx}"]`).classList.add('ai-rep-rejected');
        applyBtn.disabled = accepted.size === 0;
        applyBtn.textContent = accepted.size > 0 ? `Apply ${accepted.size}` : 'Apply Accepted';
      });
    });

    applyBtn.addEventListener('click', async () => {
      if (accepted.size === 0) return;
      applyBtn.disabled = true;
      applyBtn.textContent = 'Saving…';

      const slotMap = { open: 'HymnOpen', offertory: 'HymnOffertory', communion: 'HymnCommunion', close: 'HymnClose' };
      const fields = {};
      for (const [slot, s] of accepted) {
        if (slotMap[slot] && s.work_id) fields[slotMap[slot]] = s.work_id;
      }

      try {
        const ok = await dataService.update('Dienste', serviceId, fields);
        if (ok) {
          notify.success(`${accepted.size} suggestion${accepted.size > 1 ? 's' : ''} applied`);
          if (typeof onApply === 'function') onApply(fields);
          overlay.remove();
        } else {
          notify.error('Save failed');
          applyBtn.disabled = false;
        }
      } catch (e) {
        notify.error('Error: ' + e.message);
        applyBtn.disabled = false;
      }
    });

  } catch (e) {
    body.innerHTML = `<div class="ai-rep-error">Connection error: ${escape(e.message)}</div>`;
  }
}

function slotLabel(slot) {
  return ({ open: 'Opening Hymn', offertory: 'Offertory', communion: 'Communion', close: 'Closing Hymn' }[slot] || slot);
}

function escape(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
}
