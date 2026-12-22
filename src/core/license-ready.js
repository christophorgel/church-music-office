/**
 * src/core/license-ready.js — fehlende Lizenzangaben + wöchentliches To-do (OLQA, seit 06.10.2026).
 *
 * Statt eines „Ready"-Knopfs je Gottesdienst: Für die Gottesdienste dieser und der nächsten zwei Wochen
 * wird geprüft, ob jedes gemeldete Stück (Gemeindegesang, src/core/license-info.js) eine Lizenz hat
 * und jedes abgedruckte eine Copyright-Zeile. Fehlt etwas, steht für die eingestellte Person
 * (AppConfig license_todo_user, Büro) ein To-do in ihrer Liste (api/license-todo.php). Ein Klick
 * darauf öffnet die Liste zum Nachtragen (gespeichert über api/license-fill.php, ohne Archiv-Rechte).
 * Ist alles ausgefüllt, wird das To-do erledigt.
 * Die Stücke einer Messe ermittelt dieselbe Regel wie Insights → Licensing (license-report.js).
 * Seit 12.11.2026 wie beim Upload („Add to archive"): Beim Öffnen der Liste liest die KI die ©-Angabe von der
 * Noten-PDF jedes Stücks ohne Copyright-Zeile (api/license-credits.php), der Lizenz-Baustein schreibt sie in die
 * vorgeschriebene Form und schlägt die Lizenz nach denselben Regeln vor (hellblau). Steht schon eine Zeile da,
 * fehlt aber die Lizenz, wird diese Zeile gelesen. Der Mensch prüft und speichert.
 * Ebenso eine Zeile ohne © (gemeinfreies Lied aus einem OneLicense-Gesangbuch): umgeschrieben bekommt sie ein ©
 * vorn („© Words: …; Music: …") und wird im Worship Aid gedruckt.
 * Was man selbst ändert (Lizenz wählen, Zeile/Publisher/Song no. tippen), wird sofort je Stück gespeichert
 * (12.11.2026) — nicht erst mit Save. KI-Vorschläge (hellblau) speichert erst Save oder eine eigene Änderung.
 * Daneben die Vorschau der Noten (dieselbe PDF, die gelesen wird; Blättern mit ‹ ›, Lupe) und zwei KI-Knöpfe:
 * „Read © again with AI" (ganze Suche wie beim Upload; „Read this page" am 12.11.2026 wieder entfernt — doppelt).
 */

import { dataService } from '/src/core/data-service.js';
import { modalManager } from '/src/components/modal-manager.js';
import { notify } from '/src/core/notifications.js';
import { logger } from '/src/core/logger.js';
import { escapeHtml } from '/src/core/utils.js';
import { parishToday, startOfWeek, addDays } from '/src/core/parish-time.js';
import { findLinkedMainMass } from '/modules/Services/linked-mass.js';
import { servicePlan, linkShape, SERVICE_WORK_COLUMNS, isReportableType } from '/src/core/license-report.js';
import { setOneLicenseHymnals, setWorkIndex, inheritsFrom, effectiveSource, missingInfo, isCongregational, entryOf } from '/src/core/license-info.js';
import { mountLicenseBuilder } from '/src/core/license-builder.js';

const idOf = r => String(r?.id ?? r?.fields?.id ?? r?.DiensteID ?? '');
const flat = r => (r && r.fields) ? { ...r.fields, id: r.id } : r;

/** Lizenzdaten laden (Gesangbücher für „Report to OneLicense", Werke, Gottesdienste, Typen). */
async function loadLicenseData() {
    const [hymnals, works] = await Promise.all([dataService.load('Hymnals'), dataService.load('Works'),
        dataService.load('Dienste'), dataService.load('ServiceTypes'), dataService.load('Composer')]);
    setOneLicenseHymnals(hymnals || []);
    setWorkIndex(works || []);
}

/** Zeitraum des To-dos: Montag dieser Woche bis Sonntag in zwei Wochen — immer mindestens zwei Wochen voraus. */
function licenseWindow(today = parishToday()) {
    const mon = startOfWeek(today, 1);
    return { from: mon, to: addDays(mon, 20) };
}

/** Werk-IDs eines Gottesdienstes (gekoppelte Wochenendmesse: eigene Einträge vor Master). */
function servicePieces(serviceId) {
    const services = (dataService.get('Dienste') || []).map(flat);
    const svc = services.find(s => idOf(s) === String(serviceId));
    if (!svc) return [];
    const mainShape = findLinkedMainMass(linkShape(svc), services.map(linkShape));
    const main = mainShape ? services.find(s => idOf(s) === String(mainShape.id)) || null : null;
    const plan = servicePlan(svc, main);
    const ids = [];
    for (const col of SERVICE_WORK_COLUMNS) {
        const n = Number(plan[col]?.value);
        if (n > 0) ids.push(String(n));
    }
    return [...new Set(ids)];
}

/** Gottesdienste eines Zeitraums, die gemeldet werden (wie der Bericht: Typ, kein Ghost, nicht eigenständig). */
function servicesBetween(from, to) {
    const types = new Map((dataService.get('ServiceTypes') || []).map(t => [Number(t.ServiceTypesID ?? t.id), t]));
    return (dataService.get('Dienste') || []).map(flat).filter(s => {
        const d = String(s.Datum || '').slice(0, 10);
        if (!d || d < from || d > to) return false;
        if (String(s.Status || '').toLowerCase() === 'ghost') return false;
        if (Number(s.Standalone) === 1 || s.Standalone === true) return false;   // French Mass: ohne Musik
        return isReportableType(types.get(Number(s.Auswahl)));
    });
}

/**
 * Fehlende Lizenzangaben: [{ workId, work, reasons, parts, used }]
 * Messteile/Alleluia-Verse ohne eigene Angaben werden an ihrem Sammelband nachgetragen (einmal
 * für alle Teile) — dann steht der Band in der Liste, `parts` nennt die Teile.
 */
function missingFor(serviceIds) {
    const byId = new Map((dataService.get('Works') || []).map(w => [String(w.id ?? w.WorksID), flat(w)]));
    const svcById = new Map((dataService.get('Dienste') || []).map(s => [idOf(s), flat(s)]));
    const out = new Map();
    for (const sid of [].concat(serviceIds)) {
        const svc = svcById.get(String(sid));
        const when = svc ? `${String(svc.Datum).slice(5, 10).replace('-', '/')} ${String(svc.Uhrzeit || '').slice(0, 5)}`.trim() : '';
        for (const id of servicePieces(sid)) {
            const work = byId.get(id) || null;
            if (work && !isCongregational(work)) continue;   // Chor-/Orgelwerke werden nicht gemeldet
            const reasons = missingInfo(work);
            if (!reasons.length) continue;
            // Messteile ohne eigene, abweichende Zeile werden am Band nachgetragen (eine Messe = ein Eintrag)
            const parent = work ? inheritsFrom(work) : null;
            const ownless = work && !String(work.LicenseSource || '').trim() && !String(work.CopyrightText || '').trim();
            const target = work && parent && (ownless || entryOf(work) !== work) ? flat(parent) : work;
            const key = target ? String(target.id) : id;
            const entry = out.get(key) || { workId: key, work: target, reasons, parts: [], used: [] };
            if (target !== work && work && !entry.parts.includes(work.Title || '')) entry.parts.push(work.Title || '');
            if (when && !entry.used.includes(when)) entry.used.push(when);
            out.set(key, entry);
        }
    }
    return [...out.values()];
}

/** Fehlende Stücke im Zeitraum des To-dos. */
function missingInWindow(win = licenseWindow()) {
    return missingFor(servicesBetween(win.from, win.to).map(idOf));
}

async function postJson(url, body) {
    const res = await fetch(url, {
        method: 'POST', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },   // CSRF-Token setzt der globale Fetch-Interceptor
        body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    return data;
}

/**
 * To-do abgleichen: anlegen/Anzahl nachziehen, solange etwas fehlt — erledigen, wenn alles da ist.
 * Liefert { missing, changed }. Nur für die To-do-Person und Admins (der Server prüft selbst).
 */
export async function syncLicenseTodo(win = licenseWindow()) {
    await loadLicenseData();
    const missing = missingInWindow(win).length;
    const r = await postJson('/api/license-todo.php', { from: win.from, to: win.to, missing });
    return { missing, changed: !!r.changed };
}

/** Klick auf das To-do: Liste der fehlenden Stücke des Zeitraums (aus der Kennung [license:FROM..TO]). */
export async function openMissingList(note = '') {
    const m = /\[license:(\d{4}-\d{2}-\d{2})\.\.(\d{4}-\d{2}-\d{2})\]/.exec(String(note));
    const win = m ? { from: m[1], to: m[2] } : licenseWindow();
    await loadLicenseData();
    const missing = missingInWindow(win);
    if (!missing.length) notify.success('All license information is complete.');
    else await openFixDialog(missing);
    try { await syncLicenseTodo(win); } catch (e) { logger.warn('[license-todo] sync', e); }
}

// ------------------------------------------------------------------
// Nachtrags-Liste
// ------------------------------------------------------------------

function injectStyles() {
    if (document.getElementById('lic-ready-styles')) return;
    const st = document.createElement('style');
    st.id = 'lic-ready-styles';
    st.textContent = `
        /* mm-modal: der modalManager zentriert es auf dem Service-Fenster darunter */
        .lic-fix-modal { position: fixed; top: 4vh; left: 16px; right: 16px; margin: 0 auto; width: 1040px; max-width: calc(100vw - 32px);
            max-height: 86vh; display: none; flex-direction: column; background: #fff; border-radius: 12px;
            box-shadow: 0 20px 60px rgba(0,0,0,.35); }
        .lic-fix-modal.modal-active { display: flex; }
        .lic-fix-hd { padding: 16px 20px; border-bottom: 1px solid #e5e7eb; }
        .lic-fix-hd h3 { margin: 0 0 4px; font-size: 17px; }
        .lic-fix-hd p { margin: 0; color: #6b7280; font-size: 13px; }
        .lic-fix-body { padding: 12px 20px; overflow-y: auto; }
        .lic-fix-row { border: 1px solid #e5e7eb; border-radius: 8px; padding: 10px 12px; margin-bottom: 10px; }
        .lic-fix-row h4 { margin: 0 0 2px; font-size: 14px; }
        .lic-fix-why { font-size: 12px; color: #b45309; margin-bottom: 8px; }
        .lic-fix-auto { font-size: 12px; color: #1d4ed8; margin: -4px 0 8px; }
        .lic-fix-auto.is-none { color: #6b7280; }
        .lic-fix-saved { font-size: 12px; color: #047857; margin-left: 6px; font-weight: 500; }
        .lic-fix-saved.is-err { color: #b91c1c; }
        .lic-fix-main { display: grid; grid-template-columns: 300px 1fr; gap: 14px; align-items: start; }
        .lic-fix-prev .apdf-preview { margin-top: 0; }
        .lic-fix-prev .apdf-prev-img { max-height: 420px; object-fit: contain; }
        .lic-fix-noprev { font-size: 12px; color: #6b7280; border: 1px dashed #d1d5db; border-radius: 8px; padding: 18px 10px; text-align: center; }
        .lic-fix-ai { display: flex; gap: 6px; flex-wrap: wrap; margin-top: 8px; }
        .lic-fix-ai button { font: inherit; font-size: 12px; padding: 4px 10px; border: 1px solid #c7d2fe; background: #eef2ff; color: #3730a3; border-radius: 6px; cursor: pointer; }
        .lic-fix-ai button:disabled { opacity: .5; cursor: wait; }
        @media (max-width: 760px) { .lic-fix-main { grid-template-columns: 1fr; } }
        .lic-fix-grid { display: grid; grid-template-columns: 1fr 110px; gap: 8px; align-items: start; }
        .lic-fix-grid select, .lic-fix-grid input, .lic-fix-grid textarea { width: 100%; box-sizing: border-box; font: inherit; font-size: 13px;
            padding: 6px 8px; border: 1px solid #d1d5db; border-radius: 6px; }
        .lic-fix-grid textarea { min-height: 54px; resize: vertical; }
        .lic-fix-ft { padding: 12px 20px; border-top: 1px solid #e5e7eb; display: flex; justify-content: flex-end; gap: 8px; }
        @media (max-width: 640px) { .lic-fix-grid { grid-template-columns: 1fr; } }
    `;
    document.head.appendChild(st);
}

/**
 * Wie beim Upload: ©-Angabe vom Notenblatt lesen (api/license-credits.php) und in den Baustein setzen
 * (fillNotice → api/license-parse.php: Zeile in Vorschrift-Form + Lizenzvorschlag). Zwei Stücke gleichzeitig.
 * Ohne Copyright-Zeile → PDF lesen; Zeile da, Lizenz fehlt → die vorhandene Zeile lesen. isClosed: Fenster zu → aufhören.
 */
async function autoFill(missing, builders, el, isClosed) {
    const jobs = missing.filter(({ workId, work, reasons }) => work && builders.has(String(workId))
        && (!String(work.CopyrightText || '').trim() || (reasons || []).some(r => r === 'license' || r === 'nocopyright')));
    const one = async ({ workId, work }) => {
        if (isClosed()) return;
        const b = builders.get(String(workId));
        const line = String(work.CopyrightText || '').trim();
        if (!line) return readScore(workId, b, el, 0, isClosed);
        try {
            rowStatus(el, workId, '⏳ Reading the copyright line …');
            await b.fillNotice(line);
            rowStatus(el, workId, '');
        } catch (e) {
            logger.warn('[license-ready] read line', workId, e);
            rowStatus(el, workId, '');
        }
    };
    const queue = [...jobs];
    await Promise.all([0, 1].map(async () => { while (queue.length && !isClosed()) await one(queue.shift()); }));
}

function rowStatus(el, workId, text, none = false) {
    const s = el.querySelector(`.lic-fix-row[data-work="${CSS.escape(String(workId))}"] [data-auto]`);
    if (!s) return;
    s.hidden = !text; s.textContent = text || ''; s.classList.toggle('is-none', none);
}

/** ©-Angabe von der Noten-PDF lesen (page > 0: nur diese Seite) und in den Baustein setzen. */
async function readScore(workId, builder, el, page = 0, isClosed = () => false) {
    rowStatus(el, workId, page ? `⏳ Reading page ${page} with AI …` : '⏳ Reading the © notice from the score …');
    try {
        const data = await postJson('/api/license-credits.php', page ? { work: Number(workId), page } : { work: Number(workId) });
        if (isClosed()) return;
        if (!data.credit) {
            rowStatus(el, workId, page ? `No © notice found on page ${page}.` : 'No © notice found on the score — public domain? Otherwise add the line by hand.', true);
            return;
        }
        await builder.fillNotice(data.credit);
        rowStatus(el, workId, `Read from ${page ? `page ${page}` : 'the score'}${data.file ? ` (${data.file})` : ''} — please check.`);
    } catch (e) {
        logger.warn('[license-ready] read score', workId, e);
        rowStatus(el, workId, `Could not read the score (${e.message}) — please fill in by hand.`, true);
    }
}

/** Vorschau der Noten je Stück (dieselbe PDF wie beim Lesen, api/license-credits.php peek) — vier gleichzeitig. */
async function loadPreviews(missing, el, previews, isClosed) {
    const { buildPdfPreviewBox } = await import('/src/core/behaviors/archive.js');
    const queue = missing.filter(m => m.work).map(m => String(m.workId));
    const one = async (workId) => {
        const slot = el.querySelector(`.lic-fix-row[data-work="${CSS.escape(workId)}"] [data-prev]`);
        if (!slot || isClosed()) return;
        try {
            const p = await postJson('/api/license-credits.php', { work: Number(workId), peek: true });
            if (!p.file) { slot.innerHTML = '<div class="lic-fix-noprev">No score PDF on this piece.</div>'; return; }
            const box = buildPdfPreviewBox(p.worksId || workId, p.file, p.file, 'lic-fix-pdf',
                { closable: false, single: true, from: p.from || 1, to: p.to || 0 });
            slot.replaceChildren(box);
            previews.set(workId, box);
        } catch (e) {
            slot.innerHTML = `<div class="lic-fix-noprev">No preview (${escapeHtml(e.message)})</div>`;
        }
    };
    await Promise.all([0, 1, 2, 3].map(async () => { while (queue.length && !isClosed()) await one(queue.shift()); }));
}

const REASON_TEXT = { license: 'License unknown', copyright: 'Copyright line missing',
    nocopyright: 'No © in the line yet — rewritten with © below, please check and save' };

function openFixDialog(missing) {
    injectStyles();
    return new Promise(resolve => {
        const el = document.createElement('div');
        el.className = 'lic-fix-modal mm-modal';
        el.innerHTML = `
            <div class="lic-fix-hd">
                <h3>License information missing</h3>
                <p>Fill in what is missing — saved on the piece, so it is needed only once. When everything is complete, the to-do is done.</p>
            </div>
            <div class="lic-fix-body">
                ${missing.map(({ workId, work, reasons, parts, used }) => `
                    <div class="lic-fix-row" data-work="${escapeHtml(workId)}">
                        <h4>${escapeHtml(work?.Title || `Unknown work #${workId}`)}${parts?.length ? ` <span style="font-weight:400;color:#6b7280">— for ${escapeHtml(parts.join(', '))}</span>` : ''}</h4>
                        <div class="lic-fix-why">${reasons.map(r => REASON_TEXT[r]).join(' · ')}${used?.length ? ` <span style="color:#6b7280">· ${escapeHtml(used.join(', '))}</span>` : ''}</div>
                        <div class="lic-fix-auto" data-auto hidden></div>
                        ${work ? `<div class="lic-fix-main">
                            <div class="lic-fix-prev" data-prev><div class="lic-fix-noprev">Loading the score …</div></div>
                            <div>
                                <div class="lic-fix-grid">
                                    <div data-lb-mount></div>
                                    <input data-k="LicenseNumber" placeholder="Song no." value="${escapeHtml(work.LicenseNumber || '')}" maxlength="32">
                                </div>
                                <div class="lic-fix-ai">
                                    <button type="button" data-ai="again" title="Search the score for the © notice again (last page, first page, whole first page)">🤖 Read © again with AI</button>
                                </div>
                            </div>
                        </div>` : '<div class="lic-fix-why">This piece was deleted — choose another one in the service.</div>'}
                    </div>`).join('')}
            </div>
            <div class="lic-fix-ft">
                <button type="button" class="btn ghost" data-act="cancel">Cancel</button>
                <button type="button" class="btn primary" data-act="save">Save</button>
            </div>`;
        document.body.appendChild(el);
        let done = false;
        const finish = (v) => {
            if (done) return;
            done = true;
            modalManager.close(el);
            el.remove();
            resolve(v);
        };
        // Lizenz-Auswahl + Copyright-Zeile nach Vorschrift (src/core/license-builder.js) je Stück
        const composers = new Map((dataService.get('Composer') || []).map(c => [String(c.ComposerID ?? c.id), c]));
        const builders = new Map();
        for (const { workId, work } of missing) {
            const mount = work && el.querySelector(`.lic-fix-row[data-work="${CSS.escape(String(workId))}"] [data-lb-mount]`);
            if (!mount) continue;
            const c = composers.get(String(work.ComposerID || ''));
            builders.set(String(workId), mountLicenseBuilder({
                mount, source: work.LicenseSource || effectiveSource(work), credit: work.CopyrightText || '',
                publisher: work.Publisher || '', title: work.Title || '', showPublisher: true,
                composerName: c ? [c.FirstName, c.LastName].filter(Boolean).join(' ') : '',
            }));
        }
        modalManager.open(el, { closeOnBackdrop: false, onClose: () => { if (!done) { done = true; flushOnClose(); el.remove(); resolve(false); } } });
        let flushOnClose = () => {};
        const previews = new Map();
        loadPreviews(missing, el, previews, () => done);
        autoFill(missing, builders, el, () => done);
        el.querySelector('.lic-fix-body').addEventListener('click', async (e) => {
            const btn = e.target.closest('[data-ai]');
            if (!btn) return;
            const row = btn.closest('.lic-fix-row');
            const b = builders.get(row.dataset.work);
            if (!b) return;
            row.querySelectorAll('[data-ai]').forEach(x => { x.disabled = true; });
            try { await readScore(row.dataset.work, b, el); }
            finally { row.querySelectorAll('[data-ai]').forEach(x => { x.disabled = false; }); }
        });
        // Eigene Änderungen sofort speichern (nur echte Eingaben — KI-Umschreiben löst keine DOM-Events aus)
        const timers = new Map();
        const saveRow = async (row) => {
            clearTimeout(timers.get(row.dataset.work)); timers.delete(row.dataset.work);
            const b = builders.get(row.dataset.work);
            if (!b) return;
            const fields = { ...b.get(), LicenseNumber: row.querySelector('[data-k="LicenseNumber"]').value.trim() || null };
            let tag = row.querySelector('.lic-fix-saved');
            if (!tag) { tag = document.createElement('span'); tag.className = 'lic-fix-saved'; row.querySelector('h4').appendChild(tag); }
            try {
                await postJson('/api/license-fill.php', { workId: Number(row.dataset.work), ...fields });
                dataService.updateLocalRecord('Works', row.dataset.work, fields);
                tag.classList.remove('is-err'); tag.textContent = '✓ Saved';
            } catch (e) {
                logger.error('[license-ready] autosave', e);
                tag.classList.add('is-err'); tag.textContent = 'Not saved — ' + e.message;
            }
        };
        const schedule = (e, delay) => {
            if (e.target.closest('[data-ai]') || !e.target.matches('input, select, textarea')) return;
            const row = e.target.closest('.lic-fix-row');
            if (!row || !builders.has(row.dataset.work)) return;
            clearTimeout(timers.get(row.dataset.work));
            timers.set(row.dataset.work, setTimeout(() => saveRow(row), delay));
        };
        const body = el.querySelector('.lic-fix-body');
        body.addEventListener('change', (e) => schedule(e, e.target.matches('select') ? 0 : 300));
        body.addEventListener('input', (e) => { if (!e.target.matches('select')) schedule(e, 1200); });
        const flush = () => Promise.all([...timers.keys()].map(id => saveRow(el.querySelector(`.lic-fix-row[data-work="${CSS.escape(id)}"]`))));
        flushOnClose = () => { flush(); };   // ✕/Esc: Offenes noch wegschreiben (Elemente bleiben im Speicher)
        el.querySelector('[data-act="cancel"]').onclick = async () => { await flush(); finish(false); };
        el.querySelector('[data-act="save"]').onclick = async (ev) => {
            const btn = ev.currentTarget;
            btn.disabled = true;
            try {
                for (const row of el.querySelectorAll('.lic-fix-row')) {
                    const b = builders.get(row.dataset.work);
                    if (!b) continue;
                    const fields = { ...b.get(), LicenseNumber: row.querySelector('[data-k="LicenseNumber"]').value.trim() || null };
                    // Über api/license-fill.php: das Büro darf genau diese Felder, ohne Archiv-Rechte
                    await postJson('/api/license-fill.php', { workId: Number(row.dataset.work), ...fields });
                    dataService.updateLocalRecord('Works', row.dataset.work, fields);
                }
                finish(true);
            } catch (e) {
                logger.error('[license-ready] works', e);
                notify.error('Could not save the license information');
                btn.disabled = false;
            }
        };
    });
}

