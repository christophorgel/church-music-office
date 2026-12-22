/**
 * src/core/work-scorings.js — Besetzungen (Scorings) je Werk (13.12.2026), Server: api/work-scorings.php.
 *
 * - Archiv → Scores-Fenster: Knopf „🎼 Scorings" öffnet openScoringsManager (Fassungen anlegen, Dateien abhaken,
 *   Standard festlegen); Filter-Knöpfe im Kopf zeigen nur die Dateien einer Fassung (src/core/behaviors/archive.js).
 * - Hochladen in eine Fassung: setUploadTarget(workId, scoringId) (= gewählter Filter) — uploadFileToWork (FileUploader.js) ordnet die
 *   neue Datei danach zu; aufgeteilte Stimmen erben die Fassung serverseitig (orchestra-parts.php).
 * - Arrangement für Hymnen (15.12.2026): im selben Fenster „Use as arrangement for these hymnal editions" — Haken je
 *   Hymnal-Ausgabe (ArrangementHymns, sofort gespeichert). Nur angehakte Ausgaben bieten das Arrangement im Dienst an.
 * - Dienst: loadServiceScorings / setServiceScoring / seatsFromScorings für den Instrumente-Reiter im
 *   Anwesenheitsfenster (modale/EnsembleModal.js). Die Musiker-Mappen nehmen nur Stimmen der gewählten Fassung.
 */
import { notify } from '/src/core/notifications.js';
import { modalManager } from '/src/components/modal-manager.js';
import { escapeHtml } from '/src/core/utils.js';
import { authService } from '/src/core/auth-service.js';

const API = '/api/work-scorings.php';
const esc = (v) => escapeHtml(v == null ? '' : String(v));

export async function wsPost(body) {
    const r = await fetch(API, {
        method: 'POST', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': authService.getCsrfToken?.() || '' },
        body: JSON.stringify(body),
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok || d.error) throw new Error(d.error || `HTTP ${r.status}`);
    return d;
}

/** Fassungen eines Werks; [] bei Fehler (Anzeige darf nicht daran scheitern). */
export async function listScorings(workId) {
    try { return (await wsPost({ action: 'list', worksId: Number(workId) })).scorings || []; }
    catch { return []; }
}

// ── Hochladen in eine Fassung ─────────────────────────────────────────────
const uploadTargets = new Map();
export function setUploadTarget(workId, scoringId) {
    if (Number(scoringId) > 0) uploadTargets.set(String(workId), Number(scoringId));
    else uploadTargets.delete(String(workId));
}
export function uploadTargetFor(workId) { return uploadTargets.get(String(workId)) || 0; }
/** Nach dem Anhängen (FileUploader.uploadFileToWork): neue Datei in die gewählte Fassung. */
export async function assignUploadedFile(workId, fileId) {
    const t = uploadTargetFor(workId);
    if (!t || !(Number(fileId) > 0)) return;
    try { await wsPost({ action: 'add_file', id: t, fileId: Number(fileId) }); }
    catch (e) { notify.warning(`File not added to the scoring: ${e.message}`); }
}

/** Datei, die normalerweise zu einer Fassung gehört (Stimme, Partitur, Dorico) — wird bei der ersten Fassung vorgehakt. */
const isScoringFile = (f, typeName) => /^(orchestra|instrumental part|full score|dorico|sibelius|finale|musescore)$/i.test(typeName || '')
    || /\.(dorico|sib|musx|mscz)$/i.test(f.FileName || '');

/**
 * Fenster „Scorings“ eines Werks.
 * @param {object} o { workId, title, files:[Files-Zeilen], typeName(f) → Dateityp, canEdit, onChanged(scorings), onClosed(scorings) }
 */
export async function openScoringsManager({ workId, title = '', files = [], typeName = () => '', canEdit = false, onChanged = () => {}, onClosed = () => {} }) {
    // Werk ohne Fassungen: der jetzige Stand ist „Original" (virtuell; der Server legt es mit der ersten eigenen Fassung an)
    const virtualOriginal = () => ({ id: -1, virtual: true, name: 'Original', notes: '', isDefault: true,
        fileIds: files.filter(f => isScoringFile(f, typeName(f))).map(f => Number(f.FilesID || f.id)) });
    const withOriginal = (list) => (list && list.length ? list : [virtualOriginal()]);
    let scorings = withOriginal(await listScorings(workId));
    let sel = scorings.find(s => s.isDefault)?.id ?? scorings[0]?.id ?? null;
    let draft = null;   // neue, noch nicht gespeicherte Fassung {name, notes, isDefault, fileIds}
    let cands = [];     // Hymnal-Ausgaben, für die dieses Werk als Arrangement freigegeben werden kann
    try { cands = (await wsPost({ action: 'arr_list', worksId: Number(workId) })).candidates || []; } catch { cands = []; }
    let dirty = false;

    const fid = (f) => Number(f.FilesID || f.id);
    const isPart = (f) => /^(orchestra|instrumental part)$/i.test(typeName(f) || '');
    const parts = files.filter(isPart).sort((a, b) => String(a.Instrument || '~').localeCompare(String(b.Instrument || '~'), undefined, { numeric: true }));
    const others = files.filter(f => !isPart(f));
    const label = (f) => (isPart(f) ? (f.Instrument || f.FileName) : `${typeName(f) || 'File'} — ${f.FileName}`);

    const el = document.createElement('div');
    el.className = 'modal ws-modal';
    el.style.cssText = 'position:fixed;inset:0;display:flex;align-items:center;justify-content:center;padding:16px;';
    document.body.appendChild(el);
    modalManager.open(el, { closeOnBackdrop: false, closeOnEsc: true, anchorToPrevious: false, onClose: (x) => { x.remove(); try { onClosed(scorings.filter(s => !s.virtual)); } catch { /* egal */ } } });
    const close = () => { try { modalManager.close(el); } catch { el.remove(); } };

    const current = () => draft || scorings.find(s => s.id === sel) || null;

    function fileRow(f, cur) {
        const on = cur ? cur.fileIds.includes(fid(f)) : false;
        const elsewhere = scorings.filter(s => s !== cur && s.fileIds.includes(fid(f))).map(s => s.name);
        return `<label style="display:flex;align-items:center;gap:8px;padding:3px 4px;border-radius:6px;cursor:${canEdit ? 'pointer' : 'default'};">
            <input type="checkbox" data-file="${fid(f)}" ${on ? 'checked' : ''} ${canEdit ? '' : 'disabled'}>
            <span style="flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${esc(f.FileName)}">${esc(label(f))}</span>
            ${elsewhere.length ? `<span style="font-size:11px;color:#94a3b8;white-space:nowrap;">also in ${esc(elsewhere.join(', '))}</span>` : ''}
        </label>`;
    }

    function render() {
        const cur = current();
        const list = scorings.map(s => `<button type="button" data-pick="${s.id}" style="display:block;width:100%;text-align:left;padding:7px 10px;margin-bottom:4px;border-radius:8px;border:1px solid ${s.id === sel && !draft ? '#6366f1' : '#e2e8f0'};background:${s.id === sel && !draft ? '#eef2ff' : '#fff'};cursor:pointer;">
                <div style="font-weight:600;font-size:13px;">${esc(s.name)}${s.isDefault ? ' <span style="font-weight:400;color:#6366f1;font-size:11px;">★ default</span>' : ''}</div>
                <div style="font-size:11px;color:#64748b;">${s.fileIds.filter(id => parts.some(p => fid(p) === id)).length} parts · ${s.fileIds.length} files</div>
            </button>`).join('')
            + (draft ? `<div style="padding:7px 10px;border-radius:8px;border:1px dashed #6366f1;background:#eef2ff;font-size:13px;font-weight:600;">New scoring</div>` : '')
            + (canEdit && !draft ? `<button type="button" data-act="new" class="btn btn-secondary" style="width:100%;margin-top:6px;">＋ New scoring</button>` : '');
        const shared = files.filter(f => !scorings.some(s => s.fileIds.includes(fid(f))));
        const body = !cur ? `<div style="color:#64748b;font-size:14px;padding:20px 4px;">
                This work has no scorings yet. Create one when the work exists in more than one instrumentation
                (e.g. <i>Original – Full Orchestra</i> and your own <i>Christmas</i> version).</div>`
            : `<div style="display:grid;grid-template-columns:1fr;gap:8px;">
                <label style="font-size:12px;color:#475569;display:flex;flex-direction:column;gap:3px;">Name<input class="form-control" style="width:100%;" data-f="name" value="${esc(cur.name)}" maxlength="120" ${canEdit ? '' : 'disabled'} placeholder="e.g. Christmas – Strings & Harp"></label>
                <label style="font-size:12px;color:#475569;display:flex;flex-direction:column;gap:3px;">Notes<input class="form-control" style="width:100%;" data-f="notes" value="${esc(cur.notes || '')}" maxlength="500" ${canEdit ? '' : 'disabled'} placeholder="optional"></label>
                <label style="font-size:13px;display:flex;gap:6px;align-items:center;"><input type="checkbox" data-f="isDefault" ${cur.isDefault ? 'checked' : ''} ${canEdit && !(cur.isDefault && !draft) ? '' : 'disabled'}> Default scoring (used when a service doesn't choose one)</label>
                ${draft && scorings.length ? `<label style="font-size:12px;color:#475569;display:flex;flex-direction:column;gap:3px;">Start with the files of
                    <select class="form-control" style="width:100%;" data-act="copy"><option value="">– nothing –</option>${scorings.map(s => `<option value="${s.id}">${esc(s.name)}</option>`).join('')}</select></label>` : ''}
            </div>
            <div style="display:flex;justify-content:space-between;align-items:baseline;margin:12px 0 4px;">
                <b style="font-size:13px;">Parts (${parts.length})</b>
                ${canEdit && parts.length ? `<span style="font-size:12px;"><a href="#" data-act="all">all</a> · <a href="#" data-act="none">none</a></span>` : ''}
            </div>
            <div style="max-height:34vh;overflow:auto;border:1px solid #e2e8f0;border-radius:8px;padding:4px;">${parts.length ? parts.map(f => fileRow(f, cur)).join('') : '<div style="color:#94a3b8;font-size:13px;padding:6px;">No instrument parts yet — upload them in the Scores window.</div>'}</div>
            ${others.length ? `<div style="margin:12px 0 4px;"><b style="font-size:13px;">Scores & other files</b></div>
            <div style="max-height:22vh;overflow:auto;border:1px solid #e2e8f0;border-radius:8px;padding:4px;">${others.map(f => fileRow(f, cur)).join('')}</div>` : ''}
            ${cur.virtual ? '<div style="font-size:12px;color:#6366f1;margin-top:8px;">Everything currently in this work is the <b>Original</b>. Use <b>＋ New scoring</b> for another version — Original is saved automatically.</div>' : ''}
            <div style="font-size:12px;color:#64748b;margin-top:8px;">Files that are in <b>no</b> scoring are used with every scoring (choir score, recordings …).${shared.length ? ` Right now: ${shared.length}.` : ''}</div>`;
        // Rechte Spalte (15.12.2026: nebeneinander statt untereinander, weniger Scrollen)
        const tunes = [...new Set(cands.map(c => c.tune).filter(Boolean))];
        const arrHtml = !cands.length ? '' : `<div style="width:360px;flex:none;padding-left:16px;border-left:1px solid #e2e8f0;">
                <b style="font-size:13px;">Use as arrangement for these hymnal editions</b>
                <div style="font-size:12px;color:#64748b;margin:2px 0 6px;">Listed are all hymns in <i>Hymn Tunes</i> with the title <i>${esc(title)}</i>${tunes.length ? ` or the tune <i>${tunes.map(esc).join(', ')}</i>` : ''}.
                    Only tick editions whose text and music fit this arrangement. In a service, a ticked hymn then offers
                    <i>🎼 Arr.: ${esc(title)}</i> next to <i>Hymnal only</i>, and the musicians get these parts.</div>
                <div style="max-height:56vh;overflow:auto;border:1px solid #e2e8f0;border-radius:8px;padding:4px;">${cands.map(c => `
                    <label style="display:flex;align-items:center;gap:8px;padding:4px;cursor:${canEdit ? 'pointer' : 'default'};">
                        <input type="checkbox" data-arr="${c.id}" ${c.approved ? 'checked' : ''} ${canEdit ? '' : 'disabled'}>
                        <span style="flex:1;min-width:0;line-height:1.25;"><span style="font-weight:600;">${esc(c.hymnal || 'No hymnal')}${c.number ? ` #${esc(c.number)}` : ''}</span>
                            <span style="display:block;font-size:12px;color:#475569;">${esc(c.title)}${c.tune ? ` <span style="color:#94a3b8;">· ${esc(c.tune)}</span>` : ''}</span></span>
                    </label>`).join('')}</div>
            </div>`;
        el.innerHTML = `<div style="background:#fff;border-radius:12px;box-shadow:0 20px 50px rgba(0,0,0,.25);width:${arrHtml ? 1180 : 780}px;max-width:100%;max-height:92vh;display:flex;flex-direction:column;">
            <div style="display:flex;align-items:center;justify-content:space-between;padding:14px 18px;border-bottom:1px solid #e2e8f0;">
                <div><div style="font-weight:600;">🎼 Scorings</div><div style="font-size:12px;color:#64748b;">${esc(title)}</div></div>
                <button type="button" data-act="close" style="background:none;border:none;font-size:22px;cursor:pointer;">&times;</button>
            </div>
            <div style="display:flex;gap:16px;padding:14px 18px;overflow:auto;">
                <div style="width:210px;flex:none;">${list || ''}</div>
                <div style="flex:1;min-width:0;">${body}</div>
                ${arrHtml}
            </div>
            <div style="display:flex;justify-content:space-between;gap:8px;padding:12px 18px;border-top:1px solid #e2e8f0;">
                <div>${canEdit && cur && !draft && !cur.virtual ? '<button type="button" class="btn btn-secondary" data-act="delete" style="color:#b91c1c;">Delete scoring</button>' : ''}</div>
                <div style="display:flex;gap:8px;">
                    <button type="button" class="btn btn-secondary" data-act="${draft ? 'discard' : 'close'}">${draft ? 'Cancel' : 'Close'}</button>
                    ${canEdit && cur ? `<button type="button" class="btn btn-primary" data-act="save">${draft ? 'Create scoring' : 'Save'}</button>` : ''}
                </div>
            </div></div>`;
    }

    /** Eingaben des Formulars in das aktuelle Objekt übernehmen. */
    function readForm() {
        const cur = current();
        if (!cur) return null;
        const v = (k) => el.querySelector(`[data-f="${k}"]`);
        if (v('name')) cur.name = v('name').value;
        if (v('notes')) cur.notes = v('notes').value;
        if (v('isDefault')) cur.isDefault = v('isDefault').checked;
        cur.fileIds = [...el.querySelectorAll('input[data-file]')].filter(i => i.checked).map(i => Number(i.dataset.file));
        return cur;
    }

    async function save() {
        const cur = readForm();
        if (!cur) return;
        if (!cur.name.trim()) { notify.info('Give the scoring a name'); return; }
        try {
            const d = await wsPost({ action: 'save', worksId: Number(workId), id: draft || cur.virtual ? 0 : cur.id, name: cur.name.trim(), notes: cur.notes || '', isDefault: !!cur.isDefault, fileIds: cur.fileIds });
            const before = new Set(scorings.filter(s => !s.virtual).map(s => s.id));
            scorings = withOriginal(d.scorings);
            if (cur.virtual) sel = scorings.find(s => s.isDefault)?.id ?? sel;
            if (draft) sel = scorings.find(s => !before.has(s.id))?.id ?? sel;
            draft = null; dirty = false;
            render();
            notify.success('Scoring saved');
            onChanged(scorings.filter(s => !s.virtual));
        } catch (e) { notify.error(e.message); }
    }

    el.addEventListener('click', async (e) => {
        const b = e.target.closest('[data-act],[data-pick]');
        if (!b || b.tagName === 'SELECT') return;
        if (b.dataset.pick) {
            if (draft || dirty) { if (!window.confirm('Discard your changes to this scoring?')) return; }
            draft = null; dirty = false; sel = Number(b.dataset.pick); render(); return;
        }
        const act = b.dataset.act;
        if (act === 'close') {
            if ((draft || dirty) && !window.confirm('Close without saving?')) return;
            close(); return;
        }
        if (act === 'discard') { draft = null; dirty = false; render(); return; }
        if (act === 'new') {
            // Neue Fassung startet leer; das Original (auch das virtuelle) bleibt Standard
            draft = { id: 0, name: '', notes: '', isDefault: false, fileIds: [] };
            render();
            el.querySelector('[data-f="name"]')?.focus();
            return;
        }
        if (act === 'all' || act === 'none') {
            e.preventDefault();
            [...el.querySelectorAll('input[data-file]')].filter(i => parts.some(p => fid(p) === Number(i.dataset.file))).forEach(i => { i.checked = act === 'all'; });
            dirty = true; return;
        }
        if (act === 'save') { await save(); return; }
        if (act === 'delete') {
            const cur = current();
            if (!cur || !window.confirm(`Delete the scoring "${cur.name}"?\n\nThe files stay in the archive — only the grouping is removed. Services that chose this scoring fall back to the default.`)) return;
            try {
                scorings = withOriginal((await wsPost({ action: 'delete', id: cur.id })).scorings);
                sel = scorings.find(s => s.isDefault)?.id ?? scorings[0]?.id ?? null;
                dirty = false; render(); notify.success('Scoring deleted'); onChanged(scorings.filter(s => !s.virtual));
            } catch (err) { notify.error(err.message); }
        }
    });
    el.addEventListener('change', async (e) => {
        if (e.target.dataset.arr) {
            const on = e.target.checked;
            try {
                cands = (await wsPost({ action: 'arr_set', worksId: Number(workId), hymnId: Number(e.target.dataset.arr), on })).candidates || cands;
                notify.success(on ? 'Arrangement available for this hymnal edition' : 'Arrangement removed from this hymnal edition');
                // Das erste Freigeben legt serverseitig „Original" an → Liste der Fassungen neu holen
                if (on && scorings.some(x => x.virtual)) { scorings = withOriginal(await listScorings(workId)); sel = scorings.find(x => x.isDefault)?.id ?? sel; }
            } catch (err) { e.target.checked = !on; notify.error(err.message); return; }
            if (!draft && !dirty) render();
            return;
        }
        if (e.target.dataset.act === 'copy') {
            const src = scorings.find(s => s.id === Number(e.target.value));
            readForm();
            if (draft) { draft.fileIds = src ? [...src.fileIds] : []; render(); el.querySelector('[data-act="copy"]').value = src ? String(src.id) : ''; }
            return;
        }
        dirty = true;
    });
    el.addEventListener('input', (e) => { if (e.target.dataset.f) dirty = true; });
    render();
}

// ── Dienst ────────────────────────────────────────────────────────────────
/** Werke dieses Dienstes mit Fassungen: [{worksId,title,chosen,effective,scorings:[{id,name,isDefault,instruments}]}]. */
export async function loadServiceScorings(serviceId, worksIds, withPreMusic = false) {
    if (!worksIds?.length && !withPreMusic) return { works: [], canEdit: false };
    return wsPost({ action: 'service', serviceId: Number(serviceId), worksIds: (worksIds || []).map(Number) });
}
export async function setServiceScoring(serviceId, worksId, scoringId) {
    return wsPost({ action: 'service_set', serviceId: Number(serviceId), worksId: Number(worksId), scoringId: Number(scoringId) || 0 });
}
/** Instrumente der gewählten Fassungen, für die noch kein Platz da ist. */
export async function seatsFromScorings(serviceId, worksIds, existingRoles) {
    return (await wsPost({ action: 'seats', serviceId: Number(serviceId), worksIds: worksIds.map(Number), existing: existingRoles })).add || [];
}
