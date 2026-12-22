/**
 * /modules/Settings/Scholars/ScholarSettings.js — Bereich „Settings" im Menü Scholars:
 * Programmbeschreibung (Abschnitte wie das Dokument der Gemeinde, Anhang „Guidelines", Unterschriftenblock),
 * Programm-Einstellungen (Stipendium, Unterrichtsminuten, Probe-/Messzeiten, Chor für die Aufnahme, Kontakt),
 * Mail-Vorlagen und Checkliste. Gespeichert in AppConfig (api/scholars.php action=config / config_save).
 */
import { escapeHtml } from '/src/core/utils.js';
import { notify } from '/src/core/notifications.js';
import { confirm } from '/src/core/confirmDialog.js';

const esc = (v) => escapeHtml(v == null ? '' : String(v));
const PLACEHOLDERS = ['{first}', '{name}', '{parents}', '{season}', '{stipend}', '{openings}', '{lessonMinutes}', '{payoutDay}', '{rehearsalDay}', '{rehearsalTime}', '{massTime}', '{warmupTime}', '{auditionDate}', '{church}', '{churchShort}', '{director}', '{directorTitle}', '{directorPhone}', '{directorEmail}'];
const SETTING_FIELDS = [
    ['stipend', 'Stipend per season ($)', 'number'], ['lessonMinutes', 'Instruction per week (minutes)', 'number'], ['openings', 'Openings this season (text in the introduction)', 'text'],
    ['payoutDay', 'Stipend presented on', 'text'], ['rehearsalDay', 'Rehearsal day', 'text'], ['rehearsalTime', 'Rehearsal time', 'text'], ['massTime', 'Sunday Mass', 'text'], ['warmupTime', 'Sunday warm-up', 'text'],
    ['directorPhone', 'Contact phone in the documents (blank = parish phone)', 'tel'], ['directorEmail', 'Contact email in the documents (blank = your user email)', 'email'],
];

/**
 * @param {HTMLElement} host
 * @param {{api: Function, post: Function, fill: Function}} io
 */
export async function renderSettings(host, io) {
    host.innerHTML = '<div class="sch-empty">Loading…</div>';
    let cfg;
    try { cfg = await io.api('action=config'); } catch (e) { host.innerHTML = `<div class="sch-empty">Could not load: ${esc(e.message)}</div>`; return; }
    const clone = (v) => JSON.parse(JSON.stringify(v));
    const program = clone(cfg.program), settings = clone(cfg.settings), templates = clone(cfg.templates), checklist = clone(cfg.checklist);

    const sectionsHtml = (list, attr) => list.map((s, i) => `
        <div class="sch-section${s.sub ? ' is-sub' : ''}" data-i="${i}">
            <div class="sch-section-hd"><input type="text" class="field-input" data-${attr}h="${i}" value="${esc(s.heading)}" placeholder="Heading">
                <label class="sch-check" title="Numbered sub-section (1., 2., …) under the previous main heading"><input type="checkbox" data-${attr}s="${i}" ${s.sub ? 'checked' : ''}> sub-section</label>
                <div class="sch-section-tools"><button type="button" data-sec="${attr}:up" data-i="${i}" title="Move up">↑</button><button type="button" data-sec="${attr}:down" data-i="${i}" title="Move down">↓</button><button type="button" data-sec="${attr}:del" data-i="${i}" title="Remove">✕</button></div></div>
            <textarea class="field-input" rows="${Math.min(12, Math.max(3, (s.text || '').split('\n').length + 1))}" data-${attr}t="${i}" placeholder="Text — a blank line starts a new paragraph, lines starting with “- ” become a., b., c. …">${esc(s.text)}</textarea>
        </div>`).join('') + `<button type="button" class="sch-add" data-sec="${attr}:add">+ Add section</button>`;

    const draw = () => {
        host.innerHTML = `
        <div class="sch-settings">
            <div class="card sch-set-card" data-card="settings">
                <div class="sch-set-hd"><div><h3>Program settings</h3>
                    <div class="sch-sub">Used in the program description, the application form and the email templates. The choir is where “Create user &amp; add to choir” puts a new scholar.</div></div>
                    <div class="sch-set-acts"><button type="button" class="btn btn-secondary btn-sm" data-act="reset-settings">Reset to default</button><button type="button" class="btn btn-primary btn-sm" data-act="save-settings">Save settings</button></div></div>
                <div class="sch-grid-3">
                    ${SETTING_FIELDS.map(([k, label, type]) => `<label class="sch-field"><span>${esc(label)}</span><input type="${type}" class="field-input" data-s="${k}" value="${esc(settings[k])}" ${type === 'number' ? 'min="0" step="1"' : ''}></label>`).join('')}
                    <label class="sch-field"><span>Choir for new scholars</span><select class="field-select" data-s="choirId"><option value="0">— none —</option>${cfg.choirs.map(c => `<option value="${c.id}" ${String(c.id) === String(settings.choirId) ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select></label>
                    <label class="sch-field"><span>Role in the choir list</span><input type="text" class="field-input" data-s="choirRole" value="${esc(settings.choirRole)}"></label>
                </div>
            </div>
            <div class="card sch-set-card" data-card="program">
                <div class="sch-set-hd"><div><h3>Program description</h3>
                    <div class="sch-sub">The document you hand to students, parents and choral teachers (📄 Program description). Placeholders: ${PLACEHOLDERS.map(p => `<code>${esc(p)}</code>`).join(' ')}. Blank line = new paragraph; lines starting with “- ” become a., b., c. …</div></div>
                    <div class="sch-set-acts"><button type="button" class="btn btn-secondary btn-sm" data-act="reset-program">Reset to default</button><button type="button" class="btn btn-primary btn-sm" data-act="save-program">Save text</button></div></div>
                <label class="sch-field"><span>Title</span><input type="text" class="field-input" data-p="title" value="${esc(program.title)}"></label>
                <div class="sch-set-sub">Sections</div>
                <div data-sections="m">${sectionsHtml(program.sections, 'm')}</div>
                <div class="sch-set-sub"><label class="sch-check"><input type="checkbox" data-p="guidelinesEnabled" ${program.guidelinesEnabled ? 'checked' : ''}> Append “Guidelines and Procedures” (second page: Sunday and rehearsal procedures)</label></div>
                <div data-guidelines ${program.guidelinesEnabled ? '' : 'hidden'}>
                    <label class="sch-field"><span>Appendix heading</span><input type="text" class="field-input" data-p="guidelinesTitle" value="${esc(program.guidelinesTitle)}"></label>
                    <div data-sections="g">${sectionsHtml(program.guidelines, 'g')}</div>
                </div>
                <div class="sch-set-sub"><label class="sch-check"><input type="checkbox" data-p="signatureEnabled" ${program.signatureEnabled ? 'checked' : ''}> Acknowledgement with signature lines (scholar and parent) at the end</label></div>
                <label class="sch-field" data-sigtext ${program.signatureEnabled ? '' : 'hidden'}><span>Acknowledgement text</span><textarea class="field-input" rows="2" data-p="signatureText">${esc(program.signatureText)}</textarea></label>
            </div>
            <div class="card sch-set-card" data-card="templates">
                <div class="sch-set-hd"><div><h3>Email templates</h3>
                    <div class="sch-sub">Starting points for ✉ Email; each message can still be edited before sending. “Audition invitation” moves an applicant to Audition, “Scholarship offer” to Offered, “Not this year” to Declined. Placeholders as above.</div></div>
                    <div class="sch-set-acts"><button type="button" class="btn btn-secondary btn-sm" data-act="reset-templates">Reset to default</button><button type="button" class="btn btn-primary btn-sm" data-act="save-templates">Save templates</button></div></div>
                ${cfg.templateKeys.map(k => `<div class="sch-template" data-t="${k}">
                    <div class="sch-grid-2">
                        <label class="sch-field"><span>Button label</span><input type="text" class="field-input" data-tl="${k}" value="${esc(templates[k].label)}"></label>
                        <label class="sch-field"><span>Subject</span><input type="text" class="field-input" data-ts="${k}" value="${esc(templates[k].subject)}"></label>
                        <label class="sch-field sch-wide"><span>Message</span><textarea class="field-input" rows="6" data-tb="${k}">${esc(templates[k].body)}</textarea></label>
                    </div></div>`).join('')}
            </div>
            <div class="card sch-set-card" data-card="checklist">
                <div class="sch-set-hd"><div><h3>Checklist</h3>
                    <div class="sch-sub">Template for every scholar’s checklist. Items marked <span class="sch-auto">auto</span> tick themselves (description sent, agreement signed, added to the choir, stipend paid) and cannot be removed.</div></div>
                    <div class="sch-set-acts"><button type="button" class="btn btn-secondary btn-sm" data-act="reset-checklist">Reset to default</button><button type="button" class="btn btn-primary btn-sm" data-act="save-checklist">Save checklist</button></div></div>
                <div data-checklist>${checklistGroups(checklist).map((g, gi) => `<div class="sch-cl-group" data-g="${gi}">
                    <div class="sch-cl-group-hd"><input type="text" class="field-input" data-g="${gi}" value="${esc(g.name)}" placeholder="Group"><button type="button" data-cl="gdel" data-g="${gi}" title="Remove group">✕</button></div>
                    ${g.items.map((it, ii) => `<div class="sch-cl-item" data-key="${esc(it.key)}"><input type="text" class="field-input" data-l value="${esc(it.label)}">${it.auto ? '<span class="sch-auto">auto</span>' : `<button type="button" data-cl="idel" data-g="${gi}" data-ii="${ii}" title="Remove">✕</button>`}</div>`).join('')}
                    <button type="button" class="sch-add" data-cl="iadd" data-g="${gi}">+ Add item</button></div>`).join('')}
                    <button type="button" class="sch-add" data-cl="gadd">+ Add group</button></div>
            </div>
        </div>`;
    };
    draw();

    // ---- Lesen aus dem DOM
    const readSections = (attr) => [...host.querySelectorAll(`[data-sections="${attr}"] .sch-section`)].map(sec => ({
        heading: sec.querySelector(`[data-${attr}h]`).value, sub: sec.querySelector(`[data-${attr}s]`).checked, text: sec.querySelector(`[data-${attr}t]`).value }));
    const readProgram = () => {
        const q = (sel) => host.querySelector(sel);
        program.title = q('[data-p="title"]').value;
        program.sections = readSections('m');
        program.guidelinesEnabled = q('[data-p="guidelinesEnabled"]').checked;
        program.guidelinesTitle = q('[data-p="guidelinesTitle"]').value;
        program.guidelines = readSections('g');
        program.signatureEnabled = q('[data-p="signatureEnabled"]').checked;
        program.signatureText = q('[data-p="signatureText"]').value;
    };
    const readSettings = () => { host.querySelectorAll('[data-s]').forEach(i => { settings[i.dataset.s] = i.value; }); };
    const readTemplates = () => { const out = {}; cfg.templateKeys.forEach(k => { out[k] = { label: host.querySelector(`[data-tl="${k}"]`).value, subject: host.querySelector(`[data-ts="${k}"]`).value, body: host.querySelector(`[data-tb="${k}"]`).value }; }); return out; };
    const readChecklist = () => {
        const out = [];
        host.querySelectorAll('[data-checklist] .sch-cl-group').forEach(g => {
            const group = g.querySelector('input[data-g]').value.trim();
            g.querySelectorAll('.sch-cl-item').forEach(it => {
                const label = it.querySelector('[data-l]').value.trim();
                if (!label) return;
                out.push({ key: it.dataset.key || slug(label), label, group });
            });
        });
        checklist.splice(0, checklist.length, ...out);
    };
    const save = async (payload, msg) => {
        try { const r = await io.post({ action: 'config_save', ...payload }); Object.assign(cfg, { program: r.program, settings: r.settings, templates: r.templates, checklist: r.checklist }); notify.success(msg); return true; }
        catch (e) { notify.error(e.message); return false; }
    };

    host.addEventListener('change', (e) => {
        if (e.target.matches('[data-p="guidelinesEnabled"]')) host.querySelector('[data-guidelines]').hidden = !e.target.checked;
        if (e.target.matches('[data-p="signatureEnabled"]')) host.querySelector('[data-sigtext]').hidden = !e.target.checked;
    });
    host.addEventListener('click', async (e) => {
        const sec = e.target.closest('[data-sec]');
        if (sec) {
            readProgram();
            const [attr, op] = sec.dataset.sec.split(':');
            const list = attr === 'm' ? program.sections : program.guidelines;
            const i = Number(sec.dataset.i);
            if (op === 'add') list.push({ heading: '', sub: list.length > 0, text: '' });
            if (op === 'del') list.splice(i, 1);
            if (op === 'up' && i > 0) [list[i - 1], list[i]] = [list[i], list[i - 1]];
            if (op === 'down' && i < list.length - 1) [list[i + 1], list[i]] = [list[i], list[i + 1]];
            draw(); return;
        }
        const cl = e.target.closest('[data-cl]');
        if (cl) {
            readChecklist();
            const groups = checklistGroups(checklist);
            const gi = Number(cl.dataset.g);
            if (cl.dataset.cl === 'gadd') groups.push({ name: 'New group', items: [] });
            if (cl.dataset.cl === 'gdel') { if (groups[gi]?.items.some(it => it.auto)) { notify.error('This group holds automatic items — move them first'); return; } groups.splice(gi, 1); }
            if (cl.dataset.cl === 'iadd') groups[gi].items.push({ key: '', label: '', group: groups[gi].name });
            if (cl.dataset.cl === 'idel') groups[gi].items.splice(Number(cl.dataset.ii), 1);
            checklist.splice(0, checklist.length, ...groups.flatMap(g => g.items.map(it => ({ ...it, group: g.name }))));
            draw(); return;
        }
        const act = e.target.closest('[data-act]')?.dataset.act;
        if (!act) return;
        if (act === 'save-settings') { readSettings(); if (await save({ settings }, 'Settings saved')) Object.assign(settings, cfg.settings); draw(); }
        if (act === 'save-program') { readProgram(); if (await save({ program }, 'Program text saved')) Object.assign(program, cfg.program); draw(); }
        if (act === 'save-templates') { if (await save({ templates: readTemplates() }, 'Templates saved')) Object.assign(templates, cfg.templates); }
        if (act === 'save-checklist') { readChecklist(); if (!checklist.length) { notify.error('Keep at least one item'); return; } if (await save({ checklist }, 'Checklist saved')) checklist.splice(0, checklist.length, ...cfg.checklist); draw(); }
        if (act.startsWith('reset-')) {
            const what = act.slice(6);
            if (!(await confirm({ title: 'Reset to default', message: `Replace your ${what === 'program' ? 'program text' : what === 'settings' ? 'program settings' : what === 'templates' ? 'email templates' : 'checklist'} with the built-in defaults from the parish documents?`, confirmText: 'Reset' }))) return;
            const r = await io.post({ action: 'config_save', reset: what }).catch(err => { notify.error(err.message); return null; });
            if (!r) return;
            Object.assign(cfg, { program: r.program, settings: r.settings, templates: r.templates, checklist: r.checklist });
            if (what === 'program') { Object.keys(program).forEach(k => delete program[k]); Object.assign(program, clone(cfg.program)); }
            else if (what === 'settings') Object.assign(settings, cfg.settings);
            else if (what === 'templates') Object.assign(templates, cfg.templates);
            else checklist.splice(0, checklist.length, ...cfg.checklist);
            draw(); notify.success('Reset to default');
        }
    });
}

function checklistGroups(list) {
    const groups = [];
    for (const it of list) { let g = groups.find(x => x.name === (it.group || '')); if (!g) { g = { name: it.group || '', items: [] }; groups.push(g); } g.items.push(it); }
    return groups;
}
function slug(s) { return String(s).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40) || 'item'; }
