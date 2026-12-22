/**
 * /src/core/save-conflict.js
 *
 * Saving the fields of a dialog without undoing what someone else saved in the meantime.
 *
 * saveChangedFields() sends the changed fields together with the values the form was filled
 * with (`base`). db-proxy writes only when none of these fields has been changed by someone
 * else since (SqlClient::lockAndCompare). If one has, nothing is written and the person saving
 * is asked, field by field, whose value stays (askWhoseValueStays). Then it tries again.
 */

import { logger } from './logger.js';

/**
 * @param {object}   o
 * @param {string}   o.table
 * @param {string|number} o.id
 * @param {object}   o.changed   fields to write, as read from the form
 * @param {object}   o.stored    the values the server had when the form was filled: the base.
 *                               A copy that belongs to the dialog, not the record the form or
 *                               the cache works with (those take defaults and values as the
 *                               form reads them). Only the fields this save deals with are
 *                               brought up to date: a field that was not sent keeps the value
 *                               the form was filled with, so that a later change to it is
 *                               still checked against what its user saw.
 * @param {function} o.describe  key → { label, show(value) } for the question
 * @param {function} [o.whoIs]   e-mail of the last save → name to show
 * @param {function} [o.ask]     the question (default askWhoseValueStays)
 * @returns {Promise<{saved:object, taken:object}|{gone:true}|{cancelled:true}>}
 *   saved = fields written, taken = fields where the other value was kept (key → that value)
 */
export async function saveChangedFields({ table, id, changed, stored, describe, whoIs, ask = askWhoseValueStays }) {
  const toSend = { ...changed };
  const taken = {};
  const url = `/api/db-proxy.php?table=${encodeURIComponent(table)}&id=${encodeURIComponent(id)}`;

  for (;;) {
    if (!Object.keys(toSend).length) return { saved: {}, taken };
    const base = {};
    for (const key of Object.keys(toSend)) base[key] = stored[key] ?? null;

    const resp = await fetch(url, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fields: toSend, base }),
    });
    const body = await resp.json().catch(() => ({}));

    if (resp.status === 404 && body.code === 'NOT_FOUND') return { gone: true };

    if (resp.status === 409 && body.code === 'CONFLICT') {
      const fields = Object.entries(body.conflicts || {}).map(([key, c]) => {
        const d = describe(key) || {};
        const show = d.show || (v => (v === null || v === undefined ? '' : String(v)));
        return { key, label: d.label || key, mine: show(toSend[key]), theirs: show(c.theirs) };
      });
      if (!fields.length) throw new Error(body.error || 'Conflict');
      const choice = await ask({ who: whoIs ? whoIs(body.modifiedBy) : body.modifiedBy, fields });
      if (!choice) return { cancelled: true };

      for (const [key, c] of Object.entries(body.conflicts)) {
        stored[key] = c.theirs;                 // what is stored now: the base of the next attempt
        if (choice[key] === 'theirs') {
          taken[key] = c.theirs;
          delete toSend[key];
        }
      }
      continue;
    }

    if (!resp.ok) throw new Error(body.error || `HTTP ${resp.status}`);

    // The fields that went out, as the server stored them (it may rewrite a value). Not the
    // rest of its record: what someone else changed there in the meantime is not what this
    // form shows.
    const now = body.data?.fields;
    for (const key of Object.keys(toSend)) stored[key] = now && key in now ? now[key] : toSend[key];
    return { saved: toSend, taken };
  }
}

// ============================================================
// The question
// ============================================================

let stylesInjected = false;
function injectStyles() {
  if (stylesInjected) return;
  stylesInjected = true;
  const style = document.createElement('style');
  style.id = 'save-conflict-styles';
  style.textContent = `
    dialog.save-conflict { border: 1px solid rgba(0,0,0,.08); border-radius: 12px; padding: 0; width: min(560px, calc(100% - 32px));
      max-height: calc(100vh - 32px); box-shadow: 0 20px 60px rgba(0,0,0,.5); color: #475569; }
    dialog.save-conflict::backdrop { background: rgba(0,0,0,.6); }
    .save-conflict-box { display: flex; flex-direction: column; max-height: calc(100vh - 34px); }
    .save-conflict h3 { margin: 0; padding: 16px 20px 12px; font-size: 1.1rem; font-weight: 600; color: #1e3a5f; border-bottom: 1px solid rgba(0,0,0,.06); }
    .save-conflict-body { padding: 14px 20px; overflow-y: auto; font-size: .95rem; line-height: 1.5; }
    .save-conflict-body > p { margin: 0 0 12px; }
    .save-conflict fieldset { border: 1px solid rgba(0,0,0,.1); border-radius: 8px; margin: 0 0 10px; padding: 8px 12px 10px; }
    .save-conflict legend { font-weight: 600; color: #1e3a5f; padding: 0 6px; }
    .save-conflict label { display: flex; gap: 8px; align-items: baseline; padding: 3px 0; cursor: pointer; }
    .save-conflict label span { flex: 0 0 92px; color: #64748b; font-size: .85rem; }
    .save-conflict label b { font-weight: 500; color: #1e293b; overflow-wrap: anywhere; }
    .save-conflict label b:empty::after { content: '(empty)'; color: #94a3b8; font-weight: 400; }
    .save-conflict footer { display: flex; justify-content: flex-end; gap: 10px; padding: 12px 20px 16px; }
    .save-conflict button { padding: 8px 18px; border-radius: 6px; font-size: .9rem; font-weight: 500; cursor: pointer; border: none; }
    .save-conflict button[value=cancel] { background: #f1f5f9; color: #475569; }
    .save-conflict button[value=ok] { background: var(--brand-gold); color: #fff; }
  `;
  document.head.appendChild(style);
}

const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

/**
 * Asks whose value stays for every field in conflict.
 * @param {{who:?string, fields:Array<{key,label,mine,theirs}>}} o
 * @returns {Promise<Object<string,'mine'|'theirs'>|null>} null = cancelled, nothing is saved
 */
function askWhoseValueStays({ who, fields }) {
  injectStyles();
  const dlg = document.createElement('dialog');
  dlg.className = 'save-conflict';
  const other = who ? esc(who) : 'Someone else';
  dlg.innerHTML = `
    <div class="save-conflict-box">
      <h3>Changed by someone else</h3>
      <div class="save-conflict-body">
        <p>${other} saved ${fields.length === 1 ? 'this field' : 'these fields'} while you had the dialog open. Nothing of yours has been saved yet. Choose which value stays.</p>
        ${fields.map((f, i) => `
          <fieldset data-key="${esc(f.key)}">
            <legend>${esc(f.label)}</legend>
            <label><input type="radio" name="f${i}" value="theirs" checked><span>Theirs</span><b>${esc(f.theirs)}</b></label>
            <label><input type="radio" name="f${i}" value="mine"><span>Yours</span><b>${esc(f.mine)}</b></label>
          </fieldset>`).join('')}
      </div>
      <footer>
        <button type="button" value="cancel">Cancel</button>
        <button type="button" value="ok">Save</button>
      </footer>
    </div>`;
  document.body.appendChild(dlg);

  // close() goes through the modal-manager (it replaces the native dialog methods), which
  // also handles Esc and a click on the backdrop: both leave returnValue empty = cancelled.
  dlg.querySelectorAll('footer button').forEach(btn => { btn.onclick = () => dlg.close(btn.value); });

  return new Promise(resolve => {
    dlg.addEventListener('close', () => {
      let choice = null;
      if (dlg.returnValue === 'ok') {
        choice = {};
        dlg.querySelectorAll('fieldset').forEach(fs => {
          choice[fs.dataset.key] = fs.querySelector('input:checked')?.value === 'mine' ? 'mine' : 'theirs';
        });
      }
      dlg.remove();
      resolve(choice);
    });
    try {
      dlg.showModal();
      // Above every other dialog of the app, like the confirm dialog (confirmDialog.js)
      dlg.style.zIndex = '2147483646';
    } catch (e) {
      logger.error('[save-conflict] could not show the question', e);
      dlg.remove();
      resolve(null);
    }
  });
}

/** Name for the e-mail address of a last save, from the users the app has loaded. */
export function nameForEmail(dataService, email) {
  if (!email) return null;
  const user = (dataService.get('Benutzer') || []).find(u => String(u.Email || '').toLowerCase() === String(email).toLowerCase());
  const name = user ? `${user.Vorname || ''} ${user.Nachname || ''}`.trim() : '';
  return name || email;
}
