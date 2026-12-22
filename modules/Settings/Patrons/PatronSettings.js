/**
 * /modules/Settings/Patrons/PatronSettings.js — Bereich „Settings" im Menü Patrons:
 * Spendenstufen (Name + Mindestbetrag je Saison), Mail-Vorlagen mit Platzhaltern und der Text für die
 * Programmheft-Liste. Gespeichert in AppConfig (api/patrons.php action=config / config_save).
 */
import { escapeHtml } from '/src/core/utils.js';
import { notify } from '/src/core/notifications.js';
import { confirm } from '/src/core/confirmDialog.js';

const esc = (v) => escapeHtml(v == null ? '' : String(v));
const PLACEHOLDERS = ['{first}', '{name}', '{display}', '{amount}', '{giftDate}', '{total}', '{season}', '{level}', '{church}', '{churchShort}', '{director}'];

/**
 * @param {HTMLElement} host
 * @param {{api: Function, post: Function}} io
 */
export async function renderSettings(host, io) {
    host.innerHTML = '<div class="pat-empty">Loading…</div>';
    let cfg;
    try { cfg = await io.api('action=config'); } catch (e) { host.innerHTML = `<div class="pat-empty">Could not load: ${esc(e.message)}</div>`; return; }
    const levels = JSON.parse(JSON.stringify(cfg.levels));
    const templates = JSON.parse(JSON.stringify(cfg.templates));
    const program = JSON.parse(JSON.stringify(cfg.program));
    const draw = () => {
        host.innerHTML = `
        <div class="pat-settings">
            <div class="card pat-set-card" data-card="levels">
                <div class="pat-set-hd"><div><h3>Giving levels</h3>
                    <div class="pat-sub">A patron’s level for a season is the highest level whose minimum their gifts in that season (July – June) reach. Levels can be set by hand per patron and season.</div></div>
                    <div class="pat-set-acts"><button type="button" class="btn btn-secondary btn-sm" data-act="reset-levels">Reset to default</button><button type="button" class="btn btn-primary btn-sm" data-act="save-levels">Save levels</button></div></div>
                <div class="pat-levels" data-levels>
                    <div class="pat-level-row pat-level-head"><span>Level</span><span>Minimum per season ($)</span><span></span></div>
                    ${levels.map((l, i) => `<div class="pat-level-row" data-i="${i}">
                        <input type="text" class="field-input" data-ll="${i}" value="${esc(l.label)}" placeholder="Label">
                        <input type="number" class="field-input" data-lm="${i}" value="${esc(l.min)}" min="0" step="1">
                        <button type="button" class="pat-icon-btn" data-level="del" data-i="${i}" title="Remove level">✕</button></div>`).join('')}
                    <button type="button" class="pat-add" data-level="add">+ Add level</button>
                </div>
            </div>
            <div class="card pat-set-card" data-card="program">
                <div class="pat-set-hd"><div><h3>Program listing</h3>
                    <div class="pat-sub">Heading and introduction above the names in the concert program. Placeholders: <code>{church}</code> = ${esc(cfg.church.church)}, <code>{season}</code> = e.g. 2026/27.</div></div>
                    <div class="pat-set-acts"><button type="button" class="btn btn-secondary btn-sm" data-act="reset-program">Reset to default</button><button type="button" class="btn btn-primary btn-sm" data-act="save-program">Save text</button></div></div>
                <div class="pat-grid-2">
                    <label class="pat-field pat-wide"><span>Heading</span><input type="text" class="field-input" data-p="heading" value="${esc(program.heading)}"></label>
                    <label class="pat-field pat-wide"><span>Introduction</span><textarea class="field-input" rows="3" data-p="intro">${esc(program.intro)}</textarea></label>
                    <label class="pat-field"><span>Label for anonymous gifts</span><input type="text" class="field-input" data-p="anonymousLabel" value="${esc(program.anonymousLabel)}"></label>
                    <div class="pat-field"><span>Order</span><label class="pat-check"><input type="checkbox" data-p="descending" ${program.descending ? 'checked' : ''}> Highest level first</label><label class="pat-check"><input type="checkbox" data-p="showCounts" ${program.showCounts ? 'checked' : ''}> Show the number of names per level</label></div>
                </div>
            </div>
            <div class="card pat-set-card" data-card="templates">
                <div class="pat-set-hd"><div><h3>Email templates</h3>
                    <div class="pat-sub">Starting points for the ✉ Email dialog; you can still edit each message before sending. Placeholders: ${PLACEHOLDERS.map(p => `<code>${esc(p)}</code>`).join(' ')}.</div></div>
                    <div class="pat-set-acts"><button type="button" class="btn btn-secondary btn-sm" data-act="reset-templates">Reset to default</button><button type="button" class="btn btn-primary btn-sm" data-act="save-templates">Save templates</button></div></div>
                ${cfg.templateKeys.map(k => `<div class="pat-template" data-t="${k}">
                    <div class="pat-grid-2">
                        <label class="pat-field"><span>Button label</span><input type="text" class="field-input" data-tl="${k}" value="${esc(templates[k].label)}"></label>
                        <label class="pat-field"><span>Subject</span><input type="text" class="field-input" data-ts="${k}" value="${esc(templates[k].subject)}"></label>
                        <label class="pat-field pat-wide"><span>Message</span><textarea class="field-input" rows="6" data-tb="${k}">${esc(templates[k].body)}</textarea></label>
                    </div></div>`).join('')}
            </div>
        </div>`;
    };
    draw();

    const readLevels = () => {
        const out = [];
        host.querySelectorAll('[data-ll]').forEach(inp => { const i = inp.dataset.ll; out.push({ key: levels[i]?.key || '', label: inp.value.trim(), min: Number(host.querySelector(`[data-lm="${i}"]`).value) || 0 }); });
        return out.filter(l => l.label);
    };
    const readProgram = () => ({ heading: host.querySelector('[data-p="heading"]').value, intro: host.querySelector('[data-p="intro"]').value, anonymousLabel: host.querySelector('[data-p="anonymousLabel"]').value,
                                 descending: host.querySelector('[data-p="descending"]').checked, showCounts: host.querySelector('[data-p="showCounts"]').checked });
    const readTemplates = () => { const out = {}; cfg.templateKeys.forEach(k => { out[k] = { label: host.querySelector(`[data-tl="${k}"]`).value, subject: host.querySelector(`[data-ts="${k}"]`).value, body: host.querySelector(`[data-tb="${k}"]`).value }; }); return out; };
    const save = async (payload, msg) => {
        try { const r = await io.post({ action: 'config_save', ...payload }); Object.assign(cfg, { levels: r.levels, templates: r.templates, program: r.program }); notify.success(msg); }
        catch (e) { notify.error(e.message); }
    };

    host.addEventListener('click', async (e) => {
        const lv = e.target.closest('[data-level]')?.dataset.level;
        if (lv) {
            levels.splice(0, levels.length, ...readLevels());
            if (lv === 'add') levels.push({ key: '', label: '', min: (levels.at(-1)?.min || 0) * 2 || 100 });
            if (lv === 'del') levels.splice(Number(e.target.closest('[data-i]').dataset.i), 1);
            draw(); return;
        }
        const act = e.target.closest('[data-act]')?.dataset.act;
        if (!act) return;
        if (act === 'save-levels') { const l = readLevels(); if (!l.length) { notify.error('Keep at least one level'); return; } await save({ levels: l }, 'Levels saved'); levels.splice(0, levels.length, ...cfg.levels); draw(); }
        if (act === 'save-program') { await save({ program: readProgram() }, 'Program text saved'); Object.assign(program, cfg.program); }
        if (act === 'save-templates') { await save({ templates: readTemplates() }, 'Templates saved'); Object.assign(templates, cfg.templates); }
        if (act.startsWith('reset-')) {
            const what = act.slice(6);
            if (!(await confirm({ title: 'Reset to default', message: `Replace your ${what === 'levels' ? 'giving levels' : what === 'program' ? 'program text' : 'email templates'} with the built-in defaults?`, confirmText: 'Reset' }))) return;
            const r = await io.post({ action: 'config_save', reset: what }).catch(err => { notify.error(err.message); return null; });
            if (!r) return;
            Object.assign(cfg, { levels: r.levels, templates: r.templates, program: r.program });
            if (what === 'levels') levels.splice(0, levels.length, ...cfg.levels); else if (what === 'program') Object.assign(program, cfg.program); else Object.assign(templates, cfg.templates);
            draw(); notify.success('Reset to default');
        }
    });
}
