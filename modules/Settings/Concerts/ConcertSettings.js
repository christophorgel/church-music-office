/**
 * /modules/Settings/Concerts/ConcertSettings.js — Bereich „Settings" im Menü Concerts:
 * Policy-Text und Agreement (Abschnitte, Klauseln, COVID-Waiver), Gebührensätze je Kategorie und die
 * Checklisten-Vorlage. Gespeichert in AppConfig (api/concerts.php action=config / config_save).
 * Platzhalter in den Texten: {church}, {churchShort}, {director}.
 */
import { escapeHtml } from '/src/core/utils.js';
import { notify } from '/src/core/notifications.js';
import { confirm } from '/src/core/confirmDialog.js';

const esc = (v) => escapeHtml(v == null ? '' : String(v));
const slug = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40) || ('item_' + Math.random().toString(36).slice(2, 8));

/**
 * @param {HTMLElement} host
 * @param {{api: Function, post: Function}} io
 */
export async function renderSettings(host, io) {
    host.innerHTML = '<div class="con-empty">Loading…</div>';
    let cfg;
    try { cfg = await io.api('action=config'); } catch (e) { host.innerHTML = `<div class="con-empty">Could not load: ${esc(e.message)}</div>`; return; }
    // Arbeitskopien (Bearbeitung im Browser, Speichern je Karte)
    const policy = JSON.parse(JSON.stringify(cfg.policy));
    const fees = JSON.parse(JSON.stringify(cfg.fees));
    const checklist = JSON.parse(JSON.stringify(cfg.checklist));
    const attRate = Number(cfg.attendantRate ?? 350);
    const attCell = `<td><div class="con-inline"><strong>$${esc(attRate)}</strong> per performance day</div><div class="con-sub">fixed</div></td>`;
    const draw = () => {
        host.innerHTML = `
        <div class="con-settings">
            <div class="card con-set-card" data-card="policy">
                <div class="con-set-hd"><div><h3>Policy &amp; agreement text</h3>
                    <div class="con-sub">What the Facilities Use Document says. Placeholders: <code>{church}</code> = ${esc(cfg.church.church)}, <code>{churchShort}</code> = ${esc(cfg.church.churchShort)}, <code>{director}</code> = ${esc(cfg.church.director)}. Blank line = new paragraph.</div></div>
                    <div class="con-set-acts"><button type="button" class="btn btn-secondary btn-sm" data-act="reset-policy">Reset to default</button><button type="button" class="btn btn-primary btn-sm" data-act="save-policy">Save text</button></div></div>
                <div class="con-grid-2">
                    <label class="con-field"><span>Title</span><input type="text" class="field-input" data-p="title" value="${esc(policy.title)}"></label>
                    <label class="con-field"><span>Subtitle</span><input type="text" class="field-input" data-p="subtitle" value="${esc(policy.subtitle)}"></label>
                </div>
                <div class="con-set-sub">Policy sections</div>
                <div data-sections>${policy.sections.map((s, i) => `
                    <div class="con-section" data-i="${i}">
                        <div class="con-section-hd"><input type="text" class="field-input" data-sh="${i}" value="${esc(s.heading)}" placeholder="Heading">
                            <div class="con-section-tools"><button type="button" data-sec="up" data-i="${i}" title="Move up">↑</button><button type="button" data-sec="down" data-i="${i}" title="Move down">↓</button><button type="button" data-sec="del" data-i="${i}" title="Remove section">✕</button></div></div>
                        <textarea class="field-input" rows="4" data-st="${i}">${esc(s.text)}</textarea>
                    </div>`).join('')}
                    <button type="button" class="con-add" data-sec="add">+ Add section</button></div>
                <div class="con-set-sub">Agreement</div>
                <label class="con-field"><span>Heading</span><input type="text" class="field-input" data-a="title" value="${esc(policy.agreement.title)}"></label>
                <label class="con-field"><span>Introduction</span><textarea class="field-input" rows="3" data-a="intro">${esc(policy.agreement.intro)}</textarea></label>
                <label class="con-field"><span>First clause – professional groups (premises and charges)</span><textarea class="field-input" rows="4" data-a="clause1">${esc(policy.agreement.clause1)}</textarea></label>
                <label class="con-field"><span>First clause – non-professional and Catholic groups (nominal charge)</span><textarea class="field-input" rows="4" data-a="clause1Standard">${esc(policy.agreement.clause1Standard || '')}</textarea></label>
                <label class="con-field"><span>Line before the fee table</span><input type="text" class="field-input" data-a="feesIntro" value="${esc(policy.agreement.feesIntro)}"></label>
                <div class="con-sub" style="margin:-4px 0 8px">The fee lines (hours, rehearsals, attendant, total) are inserted here from the concert.</div>
                <div class="con-set-sub">Further clauses</div>
                <div data-clauses>${policy.agreement.clauses.map((c, i) => `
                    <div class="con-clause" data-i="${i}"><span class="con-clause-n">${i + 1}.</span><textarea class="field-input" rows="3" data-cl="${i}">${esc(c)}</textarea><button type="button" data-clause="del" data-i="${i}" title="Remove clause">✕</button></div>`).join('')}
                    <button type="button" class="con-add" data-clause="add">+ Add clause</button></div>
                <label class="con-check"><input type="checkbox" data-a="covidEnabled" ${policy.agreement.covidEnabled ? 'checked' : ''}> Include the COVID-19 waiver</label>
                <div class="con-grid-2" data-covid ${policy.agreement.covidEnabled ? '' : 'hidden'}>
                    <label class="con-field con-wide"><span>Waiver heading</span><input type="text" class="field-input" data-a="covidTitle" value="${esc(policy.agreement.covidTitle)}"></label>
                    <label class="con-field con-wide"><span>Waiver text</span><textarea class="field-input" rows="5" data-a="covidText">${esc(policy.agreement.covidText)}</textarea></label>
                </div>
                <label class="con-field"><span>Closing (above the signatures)</span><textarea class="field-input" rows="3" data-a="closing">${esc(policy.agreement.closing)}</textarea></label>
                <div class="con-set-sub">Fees paragraph – non-professional and Catholic groups only (after the signatures, <code>{minFee}</code> = flat fee per performance)</div>
                <div class="con-grid-2">
                    <label class="con-field"><span>Heading</span><input type="text" class="field-input" data-a="feesNoteTitle" value="${esc(policy.agreement.feesNoteTitle || '')}"></label>
                    <label class="con-field con-wide"><span>Text (leave empty to omit)</span><textarea class="field-input" rows="4" data-a="feesNote">${esc(policy.agreement.feesNote || '')}</textarea></label>
                </div>
            </div>

            <div class="card con-set-card" data-card="fees">
                <div class="con-set-hd"><div><h3>Fee schedule</h3>
                    <div class="con-sub">Rates used to calculate each concert's fee from its dates. Performance and rehearsal numbers can still be changed per concert, or replaced by a special price.</div></div>
                    <div class="con-set-acts"><button type="button" class="btn btn-secondary btn-sm" data-act="reset-fees">Reset to default</button><button type="button" class="btn btn-primary btn-sm" data-act="save-fees">Save rates</button></div></div>
                <label class="con-field" style="max-width:220px"><span>Rates effective since</span><input type="date" class="field-input" data-f="effective" value="${esc(fees.effective)}"></label>
                <table class="data-table con-fee-table"><thead><tr><th>Category</th><th>Performance</th><th>Rehearsal (other day)</th><th>Staff attendant</th></tr></thead><tbody>
                    <tr><td><strong>Professional organizations</strong><div class="con-sub">Hours on the performance day, with a minimum</div></td>
                        <td><div class="con-inline">$ <input type="number" step="1" min="0" class="field-input" data-f="professional.performanceHour" value="${esc(fees.professional.performanceHour)}"> per hour, min. <input type="number" step="1" min="0" max="24" class="field-input con-narrow" data-f="professional.minHours" value="${esc(fees.professional.minHours)}"> h</div></td>
                        <td><div class="con-inline">$ <input type="number" step="1" min="0" class="field-input" data-f="professional.rehearsal" value="${esc(fees.professional.rehearsal)}"></div></td>${attCell}</tr>
                    <tr><td><strong>Non-professional organizations</strong><div class="con-sub">Flat custodial and facility fee per performance</div></td>
                        <td><div class="con-inline">$ <input type="number" step="1" min="0" class="field-input" data-f="nonprofit.performance" value="${esc(fees.nonprofit.performance)}"> per performance</div></td>
                        <td><div class="con-inline">$ <input type="number" step="1" min="0" class="field-input" data-f="nonprofit.rehearsal" value="${esc(fees.nonprofit.rehearsal)}"></div></td>${attCell}</tr>
                    <tr><td><strong>Catholic Church affiliated</strong><div class="con-sub">Flat fee per performance</div></td>
                        <td><div class="con-inline">$ <input type="number" step="1" min="0" class="field-input" data-f="catholic.performance" value="${esc(fees.catholic.performance)}"> per performance</div></td>
                        <td><div class="con-inline">$ <input type="number" step="1" min="0" class="field-input" data-f="catholic.rehearsal" value="${esc(fees.catholic.rehearsal)}"></div></td>${attCell}</tr>
                </tbody></table>
                <div class="con-sub" style="margin-top:8px">How it is counted: a rehearsal on a performance day is part of that day's hours. Rehearsals on other days count as rehearsals. <strong>Staff attendant:</strong> required on every performance day only (not for rehearsals or set-up on other days), fixed rate $${esc(attRate)} per performance day — not adjustable. A concert's <strong>special price</strong> is entered in the concert under Dates &amp; fees.</div>
            </div>

            <div class="card con-set-card" data-card="checklist">
                <div class="con-set-hd"><div><h3>Checklist template</h3>
                    <div class="con-sub">Every new concert gets these items. Items marked <em>auto</em> tick themselves (document sent / received, insurance, payment).</div></div>
                    <div class="con-set-acts"><button type="button" class="btn btn-secondary btn-sm" data-act="reset-checklist">Reset to default</button><button type="button" class="btn btn-primary btn-sm" data-act="save-checklist">Save checklist</button></div></div>
                <div data-checklist>${renderChecklistEditor(checklist)}</div>
            </div>
        </div>`;
    };
    draw();

    // ---- Lesen aus dem DOM
    const readPolicy = () => {
        const q = (sel) => host.querySelector(sel);
        policy.title = q('[data-p="title"]').value; policy.subtitle = q('[data-p="subtitle"]').value;
        policy.sections = [...host.querySelectorAll('[data-sections] .con-section')].map(sec => ({ heading: sec.querySelector('[data-sh]').value, text: sec.querySelector('[data-st]').value }));
        const a = policy.agreement;
        for (const k of ['title', 'intro', 'clause1', 'clause1Standard', 'feesIntro', 'covidTitle', 'covidText', 'feesNoteTitle', 'feesNote', 'closing']) a[k] = q(`[data-a="${k}"]`).value;
        a.covidEnabled = q('[data-a="covidEnabled"]').checked;
        a.clauses = [...host.querySelectorAll('[data-clauses] [data-cl]')].map(t => t.value);
    };
    const readFees = () => {
        host.querySelectorAll('[data-f]').forEach(i => {
            const [a, b] = i.dataset.f.split('.');
            if (b) fees[a][b] = i.value; else fees[a] = i.value;
        });
    };
    const readChecklist = () => {
        const out = [];
        host.querySelectorAll('[data-checklist] .con-cl-group').forEach(g => {
            const group = g.querySelector('[data-g]').value.trim();
            g.querySelectorAll('.con-cl-item').forEach(it => {
                const label = it.querySelector('[data-l]').value.trim();
                if (!label) return;
                out.push({ key: it.dataset.key || slug(label), label, group });
            });
        });
        checklist.splice(0, checklist.length, ...out);
    };

    host.addEventListener('change', (e) => {
        if (e.target.matches('[data-a="covidEnabled"]')) host.querySelector('[data-covid]').hidden = !e.target.checked;
    });
    host.addEventListener('click', async (e) => {
        const sec = e.target.closest('[data-sec]');
        if (sec) {
            readPolicy();
            const i = Number(sec.dataset.i);
            if (sec.dataset.sec === 'add') policy.sections.push({ heading: '', text: '' });
            if (sec.dataset.sec === 'del') policy.sections.splice(i, 1);
            if (sec.dataset.sec === 'up' && i > 0) [policy.sections[i - 1], policy.sections[i]] = [policy.sections[i], policy.sections[i - 1]];
            if (sec.dataset.sec === 'down' && i < policy.sections.length - 1) [policy.sections[i + 1], policy.sections[i]] = [policy.sections[i], policy.sections[i + 1]];
            readFees(); readChecklist(); draw(); return;
        }
        const cl = e.target.closest('[data-clause]');
        if (cl) {
            readPolicy();
            if (cl.dataset.clause === 'add') policy.agreement.clauses.push('');
            if (cl.dataset.clause === 'del') policy.agreement.clauses.splice(Number(cl.dataset.i), 1);
            readFees(); readChecklist(); draw(); return;
        }
        const ck = e.target.closest('[data-ck]');
        if (ck) {
            readPolicy(); readFees(); readChecklist();
            const g = ck.dataset.g;
            if (ck.dataset.ck === 'add-group') checklist.push({ key: slug('new_' + Date.now()), label: 'New item', group: 'New group' });
            if (ck.dataset.ck === 'add-item') checklist.push({ key: slug('item_' + Date.now()), label: '', group: g });
            if (ck.dataset.ck === 'del-item') { const k = ck.closest('.con-cl-item').dataset.key; const idx = checklist.findIndex(x => x.key === k); if (idx >= 0) checklist.splice(idx, 1); }
            if (ck.dataset.ck === 'del-group') { for (let i = checklist.length - 1; i >= 0; i--) if (checklist[i].group === g && !isAuto(checklist[i].key)) checklist.splice(i, 1); }
            draw(); return;
        }
        const act = e.target.closest('[data-act]')?.dataset.act;
        if (!act) return;
        const btn = e.target.closest('button');
        try {
            if (act === 'save-policy') { readPolicy(); btn.disabled = true; const r = await io.post({ action: 'config_save', policy }); Object.assign(policy, r.policy); notify.success('Policy text saved'); }
            if (act === 'save-fees') { readFees(); btn.disabled = true; const r = await io.post({ action: 'config_save', fees }); Object.assign(fees, r.fees); notify.success('Rates saved'); }
            if (act === 'save-checklist') { readChecklist(); btn.disabled = true; const r = await io.post({ action: 'config_save', checklist }); checklist.splice(0, checklist.length, ...r.checklist); notify.success('Checklist template saved'); }
            if (act === 'reset-policy' && await confirm({ title: 'Reset policy text', message: 'Replace the text with the original wording from the parish documents? Your changes are lost after saving.', confirmText: 'Reset' })) { Object.assign(policy, JSON.parse(JSON.stringify(cfg.defaults.policy))); }
            if (act === 'reset-fees' && await confirm({ title: 'Reset rates', message: 'Replace the rates with the July 2024 schedule?', confirmText: 'Reset' })) { Object.assign(fees, JSON.parse(JSON.stringify(cfg.defaults.fees))); }
            if (act === 'reset-checklist' && await confirm({ title: 'Reset checklist', message: 'Replace the template with the original concert checklist?', confirmText: 'Reset' })) { checklist.splice(0, checklist.length, ...JSON.parse(JSON.stringify(cfg.defaults.checklist))); }
        } catch (err) { notify.error(err.message); }
        if (btn) btn.disabled = false;
        readPolicy(); readFees(); readChecklist(); draw();
    });
}

const AUTO_KEYS = ['doc_sent', 'doc_received', 'insurance', 'fees_paid'];
const isAuto = (k) => AUTO_KEYS.includes(k);

function renderChecklistEditor(list) {
    const groups = [];
    for (const it of list) { let g = groups.find(x => x.name === (it.group || '')); if (!g) { g = { name: it.group || '', items: [] }; groups.push(g); } g.items.push(it); }
    return groups.map(g => `
        <div class="con-cl-group">
            <div class="con-cl-group-hd"><input type="text" class="field-input" data-g value="${esc(g.name)}" placeholder="Group"><button type="button" data-ck="del-group" data-g="${esc(g.name)}" title="Remove group (auto items stay)">✕</button></div>
            ${g.items.map(it => `<div class="con-cl-item" data-key="${esc(it.key)}"><input type="text" class="field-input" data-l value="${esc(it.label)}" placeholder="Item">
                ${isAuto(it.key) ? '<span class="con-auto">auto</span>' : `<button type="button" data-ck="del-item" title="Remove">✕</button>`}</div>`).join('')}
            <button type="button" class="con-add" data-ck="add-item" data-g="${esc(g.name)}">+ Item</button>
        </div>`).join('') + '<button type="button" class="con-add" data-ck="add-group">+ Group</button>';
}
