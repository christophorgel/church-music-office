/**
 * /modules/Todo/TodoAttachments.js — Anhänge an Aufgaben + Druckangaben (04.10.2026, api/todo-attachments.php).
 * Drei Arten: Mappe eines Dienstes (Choir/Organist/Cantor … — öffnet immer die neueste Fassung),
 * eigene Datei (Upload, max. 8 MB) und Notendatei aus dem Archiv. Je Anhang: Anzahl, doppelseitig,
 * geheftet, farbig, Booklet.
 */
import { authService } from '/src/core/auth-service.js';
import { escapeHtml as esc } from '/src/core/utils.js';

const API = '/api/todo-attachments.php';
const KIND_ICON = { package: '📁', upload: '📎', work: '🎼' };

async function getJson(params) {
    const res = await fetch(API + '?' + new URLSearchParams(params), { credentials: 'same-origin' });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(d.error || `HTTP ${res.status}`);
    return d;
}
async function post(body) {
    const isForm = body instanceof FormData;
    const res = await fetch(API, {
        method: 'POST', credentials: 'same-origin',
        headers: { 'X-CSRF-Token': authService.getCsrfToken?.() || '', ...(isForm ? {} : { 'Content-Type': 'application/json' }) },
        body: isForm ? body : JSON.stringify(body),
    });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(d.error || `HTTP ${res.status}`);
    return d;
}

/** Anhänge mehrerer Aufgaben: { todoId: [att, …] } */
export async function loadAttachments(todoIds) {
    if (!todoIds.length) return {};
    try { return await getJson({ todos: todoIds.join(',') }); } catch { return {}; }
}

/** „🖨 30× · double-sided · stapled“ */
function printSpec(a) {
    const parts = [];
    if (a.copies) parts.push(`${a.copies}×`);
    if (a.duplex) parts.push('double-sided');
    if (a.staple) parts.push('stapled');
    if (a.booklet) parts.push('booklet');
    if (a.color) parts.push('color');
    return parts.length ? '🖨 ' + parts.join(' · ') : '';
}

/** Anhänge unter einer Aufgabe (Liste). editable = × zum Entfernen (nur Ersteller/Admin). */
export function attachmentsHtml(list = [], { editable = false } = {}) {
    if (!list.length) return '';
    installGenerateOnOpen();
    return `<div class="td-atts">${list.map(a => `<div class="td-att-wrap"><a class="td-att${a.ready ? '' : ' not-ready'}" href="${API}?open=${a.id}" target="_blank" rel="noopener"
        ${!a.ready && a.dienst ? `data-gen-dienst="${a.dienst}"` : ''}
        title="${a.ready ? 'Open' : a.dienst ? 'Not generated yet — click to generate it now' : 'Not generated yet'}"><span>${KIND_ICON[a.kind] || '📎'} ${esc(a.label)}</span>
        ${printSpec(a) ? `<b class="td-att-print">${esc(printSpec(a))}</b>` : ''}${a.ready ? '' : `<em>${a.dienst ? 'not generated yet — click to generate' : 'not generated yet'}</em>`}</a>
        ${editable ? `<button type="button" class="td-att-x" data-att-x="${a.id}" title="Remove this attachment" aria-label="Remove attachment">×</button>` : ''}</div>`).join('')}</div>`;
}

/** Bestehende Anhänge im Bearbeiten-Dialog: Druckangaben direkt änderbar, × entfernt */
export function attachmentRowsHtml(list = []) {
    if (!list.length) return '<span class="td-muted">None</span>';
    const cb = (a, k, l) => `<label class="td-check"><input type="checkbox" data-p="${k}" ${a[k] ? 'checked' : ''}> ${l}</label>`;
    return list.map(a => `<div class="td-att-row" data-att="${a.id}">
        <div class="td-att-row-head"><span>${KIND_ICON[a.kind] || '📎'} ${esc(a.label)}</span>
            <button type="button" class="td-att-x" data-att-del="${a.id}" title="Remove this attachment">Remove</button></div>
        <div class="td-att-row-print"><label class="td-check">Copies <input type="number" min="1" max="9999" data-p="copies" value="${a.copies || ''}" placeholder="–" style="width:70px"></label>
            ${cb(a, 'duplex', 'Double-sided')}${cb(a, 'staple', 'Stapled')}${cb(a, 'booklet', 'Booklet')}${cb(a, 'color', 'Color')}</div>
    </div>`).join('');
}

/** Geänderte Druckangaben der Zeilen speichern */
export async function saveAttachmentRows(root, original = []) {
    for (const row of root.querySelectorAll('.td-att-row[data-att]')) {
        const id = Number(row.dataset.att);
        const a = original.find(x => x.id === id);
        const v = (k) => row.querySelector(`[data-p="${k}"]`);
        const next = { copies: Number(v('copies').value) || null, duplex: v('duplex').checked, staple: v('staple').checked,
            booklet: v('booklet').checked, color: v('color').checked };
        if (a && (a.copies || null) === next.copies && ['duplex', 'staple', 'booklet', 'color'].every(k => !!a[k] === next[k])) continue;
        await post({ action: 'update', id, ...next });
    }
}

let servicesCache = null;
async function services() {
    if (!servicesCache) servicesCache = await getJson({ services: 1 });
    return servicesCache;
}

/** Formular „Anhang hinzufügen“ (Mappe / Datei / Archiv) + Druckangaben */
export function attachFormHtml(prefix = 'tda') {
    return `<div class="td-attform" data-prefix="${prefix}">
        <div class="td-field-row">
            <label class="td-field"><span>Attach</span><select data-a="kind">
                <option value="package">Service folder (generated)</option>
                <option value="upload">Upload a file</option>
                <option value="work">Score from the archive</option></select></label>
        </div>
        <div data-pane="package" class="td-field-row">
            <label class="td-field" style="flex:2"><span>Service</span><select data-a="dienst"><option value="">Loading…</option></select></label>
            <label class="td-field"><span>Folder</span><select data-a="role"></select></label>
        </div>
        <div data-pane="upload" hidden><label class="td-field"><span>File (max. 8 MB)</span><input type="file" data-a="file"></label></div>
        <div data-pane="work" hidden>
            <div class="td-field-row">
                <label class="td-field" style="flex:2"><span>Search the archive</span><input type="text" data-a="wq" placeholder="Title…"></label>
                <label class="td-field" style="flex:2"><span>Work</span><select data-a="work"><option value="">–</option></select></label>
            </div>
            <label class="td-field"><span>File</span><select data-a="wfile"><option value="">–</option></select></label>
        </div>
        <div class="td-field-row td-print-row">
            <label class="td-field" style="max-width:90px"><span>Copies</span><input type="number" min="1" max="9999" data-a="copies" placeholder="–"></label>
            <label class="td-check"><input type="checkbox" data-a="duplex"> Double-sided</label>
            <label class="td-check"><input type="checkbox" data-a="staple"> Stapled</label>
            <label class="td-check"><input type="checkbox" data-a="booklet"> Booklet</label>
            <label class="td-check"><input type="checkbox" data-a="color"> Color</label>
        </div>
    </div>`;
}

/**
 * Formular verdrahten. Liefert { read(), save(todoId) }: read() = Werte (für Titelvorschlag),
 * save() legt den Anhang an (wirft bei Fehler; null wenn nichts gewählt).
 */
export function bindAttachForm(root) {
    const q = (k) => root.querySelector(`[data-a="${k}"]`);
    const kindSel = q('kind');
    const showPane = () => root.querySelectorAll('[data-pane]').forEach(p => { p.hidden = p.dataset.pane !== kindSel.value; });
    kindSel.addEventListener('change', showPane);
    showPane();

    let roles = {};
    let svcList = [];
    const fillRoles = () => {
        const s = svcList.find(x => String(x.id) === q('dienst').value);
        const ready = new Set(s?.ready || []);
        const prev = q('role').value || 'choir';
        q('role').innerHTML = Object.entries(roles).map(([k, l]) => `<option value="${k}">${esc(l)}${s && !ready.has(k) ? ' (not generated yet)' : ''}</option>`).join('');
        q('role').value = roles[prev] ? prev : 'choir';
    };
    services().then(d => {
        roles = d.roles || {};
        svcList = d.services || [];
        q('dienst').innerHTML = '<option value="">– choose –</option>' + svcList.map(s => `<option value="${s.id}">${esc(s.label)}</option>`).join('');
        fillRoles();
    }).catch(() => { q('dienst').innerHTML = '<option value="">Could not load services</option>'; });
    q('dienst').addEventListener('change', fillRoles);

    let tmr = null;
    q('wq').addEventListener('input', () => {
        clearTimeout(tmr);
        tmr = setTimeout(async () => {
            const v = q('wq').value.trim();
            if (v.length < 2) return;
            const { works = [] } = await getJson({ worksearch: v }).catch(() => ({}));
            q('work').innerHTML = works.length ? works.map(w => `<option value="${w.id}">${esc(w.title)}${w.composer ? ' — ' + esc(w.composer) : ''}</option>`).join('') : '<option value="">No match</option>';
            q('work').dispatchEvent(new Event('change'));
        }, 300);
    });
    q('work').addEventListener('change', async () => {
        const id = q('work').value;
        if (!id) { q('wfile').innerHTML = '<option value="">–</option>'; return; }
        const { files = [] } = await getJson({ workfiles: id }).catch(() => ({}));
        // Server sortiert: Octavo → Piano/Organ → Full Score → Rest; die erste ist vorausgewählt
        q('wfile').innerHTML = files.map(f => `<option value="${esc(f.file)}">${esc(f.type ? f.type + ' — ' : '')}${esc(f.file)}</option>`).join('') || '<option value="">No files</option>';
    });

    const print = () => ({ copies: Number(q('copies').value) || null, duplex: q('duplex').checked, staple: q('staple').checked,
        booklet: q('booklet').checked, color: q('color').checked });
    const read = () => {
        const kind = kindSel.value;
        const svc = svcList.find(x => String(x.id) === q('dienst').value);
        return { kind, service: svc || null, role: q('role').value, roleLabel: roles[q('role').value] || '',
            file: q('file').files?.[0] || null, workTitle: q('work').selectedOptions[0]?.textContent || '', ...print() };
    };
    const filled = () => {
        const r = read();
        return r.kind === 'package' ? !!r.service : r.kind === 'upload' ? !!r.file : !!(q('work').value && q('wfile').value);
    };
    const save = async (todoId) => {
        if (!filled()) return null;
        const r = read();
        if (r.kind === 'upload') {
            const fd = new FormData();
            fd.append('action', 'upload'); fd.append('todo', todoId); fd.append('file', r.file);
            for (const k of ['copies', 'duplex', 'staple', 'booklet', 'color']) if (r[k]) fd.append(k, r[k] === true ? '1' : String(r[k]));
            return post(fd);
        }
        return post({ action: 'add', todo: todoId, kind: r.kind, dienst: r.service?.id, role: r.role,
            work: q('work').value, file: q('wfile').value, ...print() });
    };
    return { read, save, filled };
}

export async function deleteAttachment(id) { return post({ action: 'delete', id }); }

// ============================================================
// Mappe noch nicht erzeugt → beim Öffnen erzeugen (25.10.2026)
// Wie „Generate PDFs“ im Service-Fenster (generateServiceScoresDirect), nur ohne das Fenster:
// Dienst + Layout laden, Musikfelder aus dem Layout, erzeugen, dann die neue Fassung öffnen.
// ============================================================

let genInstalled = false;
const genRunning = new Set();

function installGenerateOnOpen() {
    if (genInstalled) return;
    genInstalled = true;
    document.addEventListener('click', async (e) => {
        const link = e.target.closest?.('a.td-att[data-gen-dienst]');
        if (!link) return;
        e.preventDefault();
        const dienstId = Number(link.dataset.genDienst);
        if (genRunning.has(dienstId)) return;
        genRunning.add(dienstId);
        const win = window.open('about:blank', '_blank');   // gleich öffnen, sonst blockiert der Browser das Fenster nach dem Warten
        const em = link.querySelector('em');
        if (em) em.textContent = 'generating…';
        try {
            await generateServiceFolders(dienstId, (txt) => { if (em) em.textContent = txt; });
            link.classList.remove('not-ready');
            link.removeAttribute('data-gen-dienst');
            link.title = 'Open';
            em?.remove();
            if (win) win.location.href = link.href; else window.open(link.href, '_blank');
        } catch (err) {
            win?.close();
            if (em) em.textContent = 'could not generate';
            const { notify } = await import('/src/core/notifications.js');
            notify.error(`Could not generate the folder: ${err.message || err}`);
        } finally {
            genRunning.delete(dienstId);
        }
    });
}

export async function generateServiceFolders(dienstId, progress) {
    const { dataService } = await import('/src/core/data-service.js');
    const [rows] = await Promise.all([dataService.load('Dienste'), dataService.load('ServiceTypes')]);
    const row = (rows || []).find(r => String(r.id) === String(dienstId));
    if (!row) throw new Error('Service not found');
    const record = row.fields ? { ...row.fields, id: row.id } : { ...row };
    const { loadLayout, getLayoutNameForType } = await import('/src/core/ModalLayoutRenderer.js');
    const layout = await loadLayout(getLayoutNameForType(Number(record.Auswahl)) || 'mass');
    if (!layout) throw new Error('No layout for this service');
    const { buildMusicFieldsFromLayout } = await import('/src/core/ModalBehaviors.js');
    const { generateServiceScoresDirect } = await import('/modale/ServiceMailHelper.js');
    const res = await generateServiceScoresDirect(record, buildMusicFieldsFromLayout(layout), record,
        { onProgress: (txt, pct) => progress(`${txt} ${pct ?? ''}%`.trim()) });
    if (!res?.roles?.length) throw new Error('no sheet music found');
    return res;
}
