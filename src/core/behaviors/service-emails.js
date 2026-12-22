/**
 * src/core/behaviors/service-emails.js — E-Mail-/Download-Behaviors (Modal-Split #1).
 * cantor/couple/organist-email, generate-scores, download-all, schola-pdf. Self-registering.
 */
import { behaviorRegistry } from "/src/core/behavior-registry.js";
import { _esc, capitalize, buildMusicFieldsFromLayout } from "/src/core/ModalBehaviors.js";
import { dataService } from "/src/core/data-service.js";
import { notify } from "/src/core/notifications.js";
import { authService } from "/src/core/auth-service.js";
import { logger } from "/src/core/logger.js";
import { getChoirIdsForService } from "/src/core/service-choirs.js";

// ============================================================
// 2. DOWNLOAD ALL
// ============================================================
// Liturgische Reihenfolge der Musik-Slots → bestimmt die Nummerierung (01., 02., …).
// Slots, die nicht in der Liste stehen, landen (in Layout-Reihenfolge) am Ende.
const DOWNLOAD_LITURGICAL_ORDER = [
    'Prelude', 'Processional', 'ProcessionBride', 'HymnOpen',
    'VesperPsalm1', 'VesperPsalm2', 'VesperCanticle', 'Magnificat',
    'Kyrie', 'Gloria',
    'Psalm', 'Sequence', 'Alleluia', 'LitanyOfTheSaints', 'HymnOffertory',
    'Holy', 'MysteryOfFaith', 'Amen', 'Agnus',
    'HymnCommunion', 'PostCommunionAnthem', 'HymnAfterCommunion', 'Anthem', 'Meditation', 'SongOfFarewell',
    'PresentationFlowers', 'HymnClose', 'Recessional', 'Postlude'
];

// Slots, deren NOTEN nie ins „Download All"-Bundle kommen.
const NO_SCORE_SLOTS = new Set(['Processional', 'Recessional', 'PostCommunionAnthem']);

// Fortschritts-Overlay (Spinner + Statustext) für längere Aktionen (z. B. „PDF for Musicians").
function showGenerateProgress(initialText) {
    if (!document.getElementById('gen-progress-style')) {
        const s = document.createElement('style');
        s.id = 'gen-progress-style';
        s.textContent = `
        @keyframes genspin { to { transform: rotate(360deg); } }
        .gen-progress-ov { position: fixed; inset: 0; z-index: 100000; display: flex; align-items: center; justify-content: center; background: rgba(10,12,24,.55); backdrop-filter: blur(2px); }
        .gen-progress-card { background: #ffffff; color: #1e293b; border: 1px solid rgba(0,0,0,0.08); border-radius: 12px; padding: 20px 24px; box-shadow: 0 20px 60px rgba(0,0,0,.5); font-size: .92rem; width: 340px; max-width: 84vw; }
        .gen-progress-top { display: flex; align-items: center; gap: 14px; margin-bottom: 14px; }
        .gen-progress-spin { width: 22px; height: 22px; border: 3px solid rgba(0,0,0,0.12); border-top-color: var(--brand-gold); border-radius: 50%; animation: genspin .8s linear infinite; flex-shrink: 0; }
        .gen-progress-txt { flex: 1; min-width: 0; }
        .gen-progress-pct { font-weight: 700; color: var(--brand-mid); font-variant-numeric: tabular-nums; }
        .gen-progress-track { height: 8px; background: rgba(0,0,0,0.10); border-radius: 5px; overflow: hidden; }
        .gen-progress-fill { height: 100%; width: 0%; background: linear-gradient(90deg,var(--brand-gold),var(--brand-mid)); border-radius: 5px; transition: width .25s ease; }`;
        document.head.appendChild(s);
    }
    const ov = document.createElement('div');
    ov.className = 'gen-progress-ov';
    ov.innerHTML = `
        <div class="gen-progress-card">
            <div class="gen-progress-top">
                <div class="gen-progress-spin"></div>
                <span class="gen-progress-txt"></span>
                <span class="gen-progress-pct">0%</span>
            </div>
            <div class="gen-progress-track"><div class="gen-progress-fill"></div></div>
        </div>`;
    ov.querySelector('.gen-progress-txt').textContent = initialText || 'Please wait…';
    document.body.appendChild(ov);
    return {
        update: (txt, pct) => {
            if (txt) ov.querySelector('.gen-progress-txt').textContent = txt;
            if (typeof pct === 'number') {
                const p = Math.max(0, Math.min(100, Math.round(pct)));
                ov.querySelector('.gen-progress-fill').style.width = p + '%';
                ov.querySelector('.gen-progress-pct').textContent = p + '%';
            }
        },
        close: () => ov.remove(),
    };
}

// HTML (Works.Verses etc.) → druckbarer Klartext.
function stripHtmlToText(html) {
    if (!html) return '';
    let s = String(html)
        .replace(/<\s*br\s*\/?>/gi, '\n')
        .replace(/<\/\s*(p|div|li|tr|h[1-6])\s*>/gi, '\n')
        .replace(/<[^>]+>/g, '');
    const ta = document.createElement('textarea');
    ta.innerHTML = s;
    s = ta.value;
    return s.replace(/\n{3,}/g, '\n\n').replace(/[ \t]+\n/g, '\n').trim();
}

// Composer-Datensatz → „Nachname, Vorname" (gleiche Darstellung wie im Übersichtsblatt).
function resolveComposerName(composerId, composerData) {
    if (!composerId) return '';
    const c = (composerData || []).find(x => String(x.ComposerID ?? x.fields?.ComposerID) === String(composerId));
    if (!c) return '';
    const f = c.fields || c;
    const last = (f.LastName || '').trim();
    const first = (f.FirstName || '').trim();
    if (last === 'Anonymous') return 'Anonymous';
    return last && first ? `${last}, ${first}` : last || first || '';
}

// Baut die geordnete, nummerierbare Item-Liste fürs Download-Bundle.
async function buildServiceDownloadItems(ctx, musicFields) {
    const prefix = `${ctx.prefix}Details`;
    const record = ctx.record || {};
    const getSelVal = (key) => document.getElementById(`${prefix}${key}`)?.value || '';
    const items = [];

    const [diensteData, worksData, benutzerData, composerData, categoryData] = await Promise.all([
        dataService.load('Dienste'),
        dataService.load('Works'),
        dataService.load('Benutzer'),
        dataService.load('Composer'),
        dataService.load('Category'),
    ]);
    const findWork = (id) => (worksData || []).find(w => String(w.fields?.WorksID ?? w.WorksID ?? w.id) === String(id));

    // Bulletin-Rolle (Download Bulletin): keine Chornoten — Hymn Tunes wie gehabt, alle anderen
    // Stücke nur, wenn sie eine Melody-Datei haben (z. B. Werke, die Chor und Gemeinde singen).
    const isBulletin = authService.getUser()?.accessRole === 'bulletin';
    const hymnCatIds = new Set((categoryData || [])
        .filter(c => String(c.fields?.Category ?? c.Category ?? '').toLowerCase().replace(/\s+/g, '').startsWith('hymntune'))
        .map(c => String(c.fields?.CategoryID ?? c.CategoryID ?? c.id)));
    const forBulletin = (list) => {
        if (!isBulletin) return list;
        for (const it of list) {
            if (it.kind !== 'works') continue;
            const w = findWork(it.worksId);
            if (hymnCatIds.has(String(w?.fields?.CategoryID ?? w?.CategoryID ?? ''))) continue;
            it.preferredTypes = ['melodie'];
            it.strictTypes = true;
        }
        return list;
    };

    // (1) Übersichtsblatt als Nr. 1 — exakt das PDF, das auch die Cantor-Mail erzeugt.
    try {
        const { getWeekendServices } = await import('/modale/ServiceMailHelper.js');
        const { generateServiceTitlePdf } = await import('/modale/ServiceTitlePdf.js');
        // OLQA-Wochenende: EIN Blatt für alle Messen — Master-Messe = Standard, Abweichungen rot darunter
        const { loadWeekendDeviations } = await import('/modale/ServiceMailHelper.js');
        const wk = ctx.layout?.name === 'mass'
            ? await loadWeekendDeviations(record, musicFields).catch(e => { logger.warn('[download-all] Abweichungen', e); return null; })
            : null;
        const { blob } = wk
            ? await generateServiceTitlePdf(wk.master, wk.effs, musicFields, worksData, benutzerData, composerData, { deviations: wk.deviations, standardLabel: wk.masterLabel, withCopyright: true })
            : await generateServiceTitlePdf(record, getWeekendServices(record, diensteData), musicFields, worksData, benutzerData, composerData, { withCopyright: true });
        if (blob) items.push({ kind: 'blob', blob, label: 'Overview', ext: '.pdf' });
    } catch (e) {
        logger.warn('[download-all] Übersichtsblatt übersprungen', e);
    }

    // Lessons and Carols: Nr. 2 = alle Lesungen mit Text, die Stücke danach und die Erklärungstexte (modale/LessonsCarolsPdf.js)
    if (ctx.layout?.name === 'lessons_carols') {
        try {
            const { generateLessonsCarolsPdf } = await import('/modale/LessonsCarolsPdf.js');
            const selected = Object.fromEntries(Object.keys(musicFields).map(k => [k, getSelVal(k)]));
            const live = { ...(record.fields || record) };
            ctx.dlg.querySelectorAll('[id^="' + prefix + 'Lesson"], [id$="Note"]').forEach(el => {
                const key = el.id.startsWith(prefix) ? el.id.slice(prefix.length) : '';
                if (key && 'value' in el && el.tagName !== 'SELECT') live[key] = el.value;
            });
            const blob = await generateLessonsCarolsPdf(live, { worksData, composerData, selected });
            items.push({ kind: 'blob', blob, label: 'Lessons and Notes', ext: '.pdf' });
        } catch (e) { logger.warn('[download-all] Lessons and Notes übersprungen', e); }
    }

    // (2) Musik-Slots in liturgischer Reihenfolge — Dismissals ausgeschlossen.
    let gospelAdded = false;
    // Lessons and Carols: Lesungstext vor dem Stück nach der Lesung, Erklärungstext direkt hinter dem Stück (.txt)
    const isLC = ctx.layout?.name === 'lessons_carols';
    const liveText = (k) => String(document.getElementById(`${prefix}${k}`)?.value ?? record.fields?.[k] ?? record[k] ?? '').trim();
    const NOTE_OF = { Prelude: 'PreludeNote', VesperResponsory: 'VesperResponsoryNote', Postlude: 'PostludeNote' };
    for (const key of downloadSlotOrder(musicFields)) {
        const val = getSelVal(key);
        const lesson = isLC ? /^Lesson(\d+)Music$/.exec(key) : null;
        if (lesson) {
            const n = lesson[1], ref = liveText(`Lesson${n}Ref`), text = liveText(`Lesson${n}Text`);
            if (ref || text) items.push({ kind: 'text', text: [`Lesson ${n}${ref ? ` - ${ref}` : ''}`, '', text].join('\n').trim(), label: `Lesson ${n}${ref ? ` - ${ref}` : ''}` });
        }
        if (!val) continue;
        items.push(...forBulletin(slotDownloadItems(key, musicFields[key], val, { findWork, composerData })));
        if (isLC) {
            const noteKey = lesson ? `Lesson${lesson[1]}MusicNote` : NOTE_OF[key];
            const note = noteKey ? liveText(noteKey) : '';
            if (note) {
                const w = findWork(val);
                const title = String(w?.fields?.Title ?? w?.Title ?? '').trim();
                items.push({ kind: 'text', text: [`Note - ${musicFields[key]?.label || key}${title ? `: ${title}` : ''}`, '', note].join('\n'), label: `Note - ${musicFields[key]?.label || key}` });
            }
        }
        // Gospel-Vers direkt nach dem Alleluia-Slot.
        if (key === 'Alleluia') {
            const gv = document.getElementById(`${prefix}GospelVerse`)?.value
                || record.fields?.['Gospel Verse'] || record['Gospel Verse'] || '';
            const gospelVerse = stripHtmlToText(gv);
            if (gospelVerse) { items.push({ kind: 'text', text: gospelVerse, label: 'Gospel Verse' }); gospelAdded = true; }
        }
    }

    // Chorprobe: Service-Musik (Mappe des kommenden Sonntags o. ä., rehearsal-service-music.js) ans Ende
    if (ctx.layout?.name === 'choir' && (ctx.record?.id ?? ctx.service?.id)) {
        try {
            const { loadRehearsalServiceMusic, scoreUrl } = await import('/src/core/behaviors/rehearsal-service-music.js');
            const sm = (await loadRehearsalServiceMusic(ctx.record?.id ?? ctx.service?.id)).effective;
            if (sm?.scoreId) {
                const res = await fetch(scoreUrl(sm.scoreId), { credentials: 'same-origin' });
                if (res.ok) items.push({ kind: 'blob', blob: await res.blob(), label: `Service music – ${sm.label}`, ext: '.pdf' });
            }
        } catch (e) { logger.warn('[download-all] Service-Musik übersprungen', e); }
    }

    // Gospel-Vers auch ohne Alleluia-Slot mitnehmen (z. B. Fastenzeit).
    if (!gospelAdded) {
        const gv = document.getElementById(`${prefix}GospelVerse`)?.value
            || record.fields?.['Gospel Verse'] || record['Gospel Verse'] || '';
        const gospelVerse = stripHtmlToText(gv);
        if (gospelVerse) items.push({ kind: 'text', text: gospelVerse, label: 'Gospel Verse' });
    }

    return items;
}

/** Musik-Slots in liturgischer Reihenfolge, ohne Dismissals. */
function downloadSlotOrder(musicFields) {
    // Lessons and Carols: Ablauf = Layout (Lesung für Lesung), keine Mess-Reihenfolge
    if (Object.values(musicFields).some(d => d?.layoutOrder)) {
        return Object.keys(musicFields).filter(k => { const d = musicFields[k]; return d && !d.isDismissal && d.category !== 'dismissal'; });
    }
    const orderIdx = (k) => { const i = DOWNLOAD_LITURGICAL_ORDER.indexOf(k); return i === -1 ? 999 : i; };
    return Object.keys(musicFields)
        .filter(k => { const d = musicFields[k]; return d && !d.isDismissal && d.category !== 'dismissal'; })
        .sort((a, b) => orderIdx(a) - orderIdx(b));
}

/**
 * Bundle-Einträge für EIN gewähltes Stück: Noten (optional), Choir-Blatt,
 * Psalmverse. `suffix` hängt z. B. „(ONLY Sun 10:15am)" an die Namen.
 */
function slotDownloadItems(key, def, val, { findWork, composerData, scores = true, suffix = '' }) {
    const items = [];
    const label = (def?.label || key) + suffix;
    const selWork = findWork(val);

    // Processional / Recessional / Chorstueck nach der Kommunion: NIE die Noten ins Bundle.
    // Der Cantor braucht diese Partituren im Download nicht.
    if (scores && !NO_SCORE_SLOTS.has(key)) {
        if (key === 'Alleluia') {
            // Nur die Melodie — die Refrain-Stimme, die auch ans WorshipAid geht.
            const refrainId = selWork?.fields?.AlleluiaRefrain ?? selWork?.AlleluiaRefrain ?? '';
            items.push({ kind: 'works', worksId: refrainId || val, label, preferredTypes: ['melodie', 'cantor'] });
        } else {
            items.push({ kind: 'works', worksId: val, label });
        }
    }

    // Chorstueck nach der Kommunion: die Noten bleiben draußen (NO_SCORE_SLOTS) — dafür ein Blatt
    // mit Titel und Komponist, damit im Bundle steht, was der Chor singt.
    if (key === 'PostCommunionAnthem' && selWork) {
        const title = (selWork.fields?.Title ?? selWork.Title ?? '').toString().trim();
        const composer = resolveComposerName(selWork.fields?.ComposerID ?? selWork.ComposerID, composerData);
        const head = 'Choir Anthem (after Communion)';
        if (title || composer) {
            const lines = [head + suffix, ''];
            if (title) lines.push(`Title:    ${title}`);
            if (composer) lines.push(`Composer: ${composer}`);
            items.push({ kind: 'text', text: lines.join('\n'), label: head + suffix });
        }
    }

    // Psalm-Verstext direkt nach dem Psalm-Slot.
    if (key === 'Psalm') {
        const verses = stripHtmlToText(selWork?.fields?.Verses ?? selWork?.Verses ?? '');
        if (verses) items.push({ kind: 'text', text: verses, label: 'Psalm Verses' + suffix });
    }
    return items;
}

// ============================================================
// SCHOLA PDF — Gregorianische Proprien der Schola als eine Mappe
// ============================================================
// Sichtbar nur, wenn die Messe die Schola (Chor 17) zugeordnet hat. Öffnet den Merge-Endpoint,
// der genau die in Introit/Gradual/Gospel(Alleluia)/Offertory/Communion gewählten
// gregorianischen Gesänge zu einer sauberen PDF zusammenschneidet.
const CHOIR_SCHOLA = '17';
behaviorRegistry['schola-pdf'] = {
    label: 'Schola PDF',
    description: 'One clean PDF of the Gregorian chants the Schola sings (from the selected Introit/Gradual/Alleluia/Offertory/Communion).',
    hasButton: true,
    defaultPosition: 'footer',
    params: {},
    async init(ctx) {
        const btnId = `btn${capitalize(ctx.prefix)}ScholaPdf`;
        const btn = ctx.dlg.querySelector(`#${btnId}`);
        if (!btn) return;
        const serviceId = ctx.service?.id ?? ctx.record?.id ?? (ctx.getField ? ctx.getField(ctx.record, 'id') : null);
        const hasSchola = serviceId ? getChoirIdsForService(serviceId).includes(CHOIR_SCHOLA) : false;
        if (!hasSchola) { btn.style.display = 'none'; return; }
        btn.style.display = '';
        btn.onclick = () => {
            if (!serviceId) return;
            window.open(`/api/schola-pdf.php?service=${encodeURIComponent(serviceId)}`, '_blank');
        };
    }
};

// Worship Aid für Beerdigungen (25.10.2026): Heft im Bulletin-Stil, Letter, max. 4 Seiten (modale/FuneralWorshipAid.js)
behaviorRegistry['worship-aid'] = {
    label: 'Worship Aid',
    description: 'Builds a worship aid PDF for the congregation in the style of the Sunday bulletin (Letter, up to 4 pages) from the selected music.',
    hasButton: true,
    defaultPosition: 'footer',
    params: {},
    async init(ctx) {
        const btn = ctx.dlg.querySelector(`#btn${capitalize(ctx.prefix)}WorshipAid`);
        if (!btn) return;
        btn.onclick = async () => {
            const { openFuneralWorshipAid } = await import('/modale/FuneralWorshipAid.js');
            openFuneralWorshipAid(ctx, btn);
        };
        // Gospel Verse (Funeral, 25.10.2026): gehört zum gewählten Alleluia (Works.Verses) — wird beim Wechsel
        // übernommen und beim Ändern dort gespeichert, damit man ihn nicht jedes Mal neu eingibt
        const verseEl = document.getElementById(`${ctx.prefix}DetailsFuneralVerse`);
        const acclSel = document.getElementById(`${ctx.prefix}DetailsAlleluia`);
        if (verseEl && acclSel && !verseEl._wired) {
            verseEl._wired = true;
            const workVerse = (id) => {
                const w = (dataService.get('Works') || []).find(x => String(x.id ?? x.WorksID ?? x.fields?.id) === String(id));
                const div = document.createElement('div');
                div.innerHTML = String(w?.Verses ?? w?.fields?.Verses ?? '').replace(/<br\s*\/?>/gi, ' ').replace(/<\/p>/gi, ' ');
                return (div.textContent || '').replace(/\s+/g, ' ').trim();
            };
            let lastAuto = '';
            // erst nach dem Befüllen des Fensters (Werte werden nach den Behaviors geladen)
            setTimeout(() => {
                lastAuto = acclSel.value && Number(acclSel.value) > 0 ? workVerse(acclSel.value) : '';
                if (!verseEl.value.trim() && lastAuto) verseEl.value = lastAuto;
            }, 400);
            acclSel.addEventListener('change', () => {
                const next = acclSel.value && Number(acclSel.value) > 0 ? workVerse(acclSel.value) : '';
                if (!verseEl.value.trim() || verseEl.value.trim() === lastAuto) verseEl.value = next;
                lastAuto = next;
            });
            verseEl.addEventListener('change', async () => {
                const id = acclSel.value, txt = verseEl.value.trim();
                if (!id || Number(id) <= 0 || !txt || txt === workVerse(id) || ctx.isViewOnly) return;
                if (!(authService.isAdmin() || authService.canEditArchive?.())) return;
                const html = `<p>${txt.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}</p>`;
                try {
                    if (await dataService.update('Works', id, { Verses: html })) { lastAuto = txt; notify.success('Saved as the verse of this Gospel Acclamation'); }
                } catch (e) { logger.warn('[worship-aid] verse save failed', e); }
            });
        }
        // ✂ Excerpts: Noten-Ausschnitte der gewählten Stücke (modale/WorshipAidCropper.js)
        const ex = ctx.dlg.querySelector(`#btn${capitalize(ctx.prefix)}WorshipAidExcerpts`);
        if (ex) ex.onclick = async () => {
            const { openExcerptList } = await import('/modale/WorshipAidCropper.js');
            openExcerptList(ctx);
        };
    }
};

behaviorRegistry['download-all'] = {
    label: 'Download All',
    description: 'Downloads the overview sheet + all selected music pieces as one ZIP, numbered. On an OLQA weekend the overview covers all Masses (Master = standard, deviations in red).',
    hasButton: true,
    defaultPosition: 'footer',
    params: {},
    async init(ctx) {
        const btnId = `btn${capitalize(ctx.prefix)}DownloadAll`;
        const btn = ctx.dlg.querySelector(`#${btnId}`);
        if (!btn) return;

        btn.onclick = async () => {
            btn.disabled = true;
            const ov = showGenerateProgress('Preparing overview sheet…');
            try {
                const musicFields = buildMusicFieldsFromLayout(ctx.layout);
                const items = await buildServiceDownloadItems(ctx, musicFields);
                const { downloadServiceBundle } = await import('/src/components/MusicDownloader.js');
                const record = ctx.record || {};
                const datum = record.fields?.Datum ?? record.Datum ?? '';
                const zipName = `Service-Music_${datum || 'unknown'}.zip`;
                await downloadServiceBundle(items, {
                    zipName,
                    onProgress: (txt, pct) => ov.update(txt, pct),
                });
            } catch (e) {
                logger.error('[download-all] failed', e);
                notify.error('Download failed');
            } finally {
                ov.close();
                btn.disabled = false;
            }
        };
    }
};

// ============================================================
// 3. CANTOR EMAIL
// ============================================================

/**
 * Shows a dialog asking which PDF parts to include in the cantor email.
 * Layout: Options on the left, individual music pieces on the right.
 * Piece order derived from the modal layout (interleaved: right column, left column per row).
 * Acclamations checkbox is coupled to individual acclamation pieces (and vice versa).
 * @param {Object} opts - { musicFields, record, worksData, layout }
 * @returns {Promise<{includeMassParts, includeChoirPiece, includeChoirSettings, excludedFields}|null>}
 */
function showEmailOptionsDialog({ musicFields = {}, record = {}, worksData = [], layout = null } = {}) {
    return new Promise((resolve) => {
        // --- Derive field order from layout (row-by-row: left, right per visual row) ---
        // Include ALL fields (spacers etc.) to preserve visual row alignment,
        // but only output music-select fields.
        const fieldOrder = [];
        if (layout?.sections) {
            for (const section of layout.sections) {
                const allFields = section.fields || [];
                if (!allFields.some(f => f.type === 'music-select')) continue;

                const isListable = (f) => f.type === 'music-select' || f.type === 'dismissal';
                if ((section.columns || 1) >= 2) {
                    const leftAll = allFields.filter(f => (f.column || 0) === 0);
                    const rightAll = allFields.filter(f => f.column === 1);
                    const maxLen = Math.max(leftAll.length, rightAll.length);
                    for (let i = 0; i < maxLen; i++) {
                        if (i < leftAll.length && isListable(leftAll[i])) fieldOrder.push(leftAll[i].id);
                        if (i < rightAll.length && isListable(rightAll[i])) fieldOrder.push(rightAll[i].id);
                    }
                } else {
                    for (const f of allFields) {
                        if (isListable(f)) fieldOrder.push(f.id);
                    }
                }
            }
        }
        // Fallback: EMAIL_PDF_ORDER when no layout available
        if (fieldOrder.length === 0) {
            fieldOrder.push(
                'Processional', 'ProcessionBride', 'HymnOpen', 'Kyrie', 'Gloria',
                'Psalm', 'Sequence', 'Alleluia', 'HymnOffertory', 'Holy', 'MysteryOfFaith',
                'Amen', 'Agnus', 'HymnCommunion', 'PostCommunionAnthem', 'SongOfFarewell',
                'PresentationFlowers', 'HymnClose', 'Recessional'
            );
        }

        // Build list of pieces that have a selected work
        const pieces = [];
        for (const fieldKey of fieldOrder) {
            const fieldDef = musicFields[fieldKey];
            if (!fieldDef) continue;
            const dbKey = fieldDef.dbKey || fieldKey;
            const worksId = record[dbKey] ?? record?.fields?.[dbKey];
            if (!worksId) continue;

            const work = worksData.find(w =>
                String(w.WorksID || w.Id || w.id) === String(worksId)
            );
            const title = work?.Title || work?.fields?.Title || '';
            const isAcclamation = !!fieldDef.acclamation;
            const isDismissal = !!fieldDef.isDismissal;

            pieces.push({ fieldKey, label: fieldDef.label || fieldKey, title, isAcclamation, isDismissal });
        }

        const hasPieces = pieces.length > 0;

        // Standardmäßig NICHT vorausgewählt (Cantor braucht diese Orgel-Slots i.d.R. nicht).
        const DEFAULT_OFF = new Set(['Processional', 'Recessional']);

        // Build piece checkboxes HTML
        const piecesHtml = pieces.map(p => {
            const badges = [];
            if (p.isAcclamation) badges.push('<span style="background: rgb(var(--brand-rgb) / 0.2); color: var(--brand-mid); font-size: 0.65rem; padding: 1px 5px; border-radius: 3px; flex-shrink: 0; letter-spacing: 0.3px;">ACC</span>');
            if (p.isDismissal)   badges.push('<span style="background: rgba(245,158,11,0.18); color: #fbbf24; font-size: 0.65rem; padding: 1px 5px; border-radius: 3px; flex-shrink: 0; letter-spacing: 0.3px;" title="9:30 AM Sunday only">DISMISSAL</span>');
            return `
            <label style="display: flex; align-items: center; gap: 8px; padding: 5px 0; cursor: pointer; color: #1e293b; font-size: 0.85rem;">
                <input type="checkbox" data-field="${p.fieldKey}"${DEFAULT_OFF.has(p.fieldKey) ? '' : ' checked'}
                       style="width: 16px; height: 16px; accent-color: var(--brand-gold); cursor: pointer; flex-shrink: 0;">
                <span style="flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;">
                    <strong>${_esc(p.label)}</strong>${p.title ? ` <span style="color: #64748b;">\u2013 ${_esc(p.title)}</span>` : ''}
                </span>
                ${badges.join('')}
            </label>`;
        }).join('');

        const checkboxStyle = 'width: 18px; height: 18px; accent-color: var(--brand-gold); cursor: pointer;';
        const labelStyle = 'display: flex; align-items: center; gap: 10px; padding: 8px 0; cursor: pointer; color: #1e293b; font-size: 0.9rem;';
        const sectionTitle = 'font-weight: 600; margin-bottom: 8px; color: #64748b; font-size: 0.75rem; text-transform: uppercase; letter-spacing: 0.5px;';

        // Box-Dialog wie alle anderen: Position/Rahmen/Backdrop liefert der
        // modal-manager + styles/components.css (dialog.modal-active) — kein
        // eigenes Vollbild-Overlay mehr (das bekam vom globalen Dialog-Stil
        // einen transform ab und lag halb außerhalb des Fensters).
        const dlg = document.createElement('dialog');
        Object.assign(dlg.style, { opacity: '0', transition: 'opacity 0.15s ease' });
        dlg.innerHTML = `
            <div role="dialog" style="
                background: #ffffff;
                width: min(${hasPieces ? '780px' : '420px'}, calc(100vw - var(--sidebar-w, 0px) - 48px));
                transform: scale(0.95); transition: transform 0.15s ease;
            ">
                <div style="padding: 16px 20px 12px; border-bottom: 1px solid rgba(0,0,0,0.06);">
                    <h3 style="margin: 0; font-size: 1.1rem; font-weight: 600; color: #1e293b;">PDF Email Options</h3>
                </div>
                <div style="display: flex;${!hasPieces ? ' flex-direction: column;' : ''}">
                    <div style="${hasPieces ? 'min-width: 210px;' : ''} padding: 12px 16px;${hasPieces ? ' border-right: 1px solid rgba(0,0,0,0.06);' : ''}">
                        ${hasPieces
                            ? `<div style="${sectionTitle}">Options</div>`
                            : '<p style="margin: 0 0 14px 0; font-size: 0.95rem; color: #475569;">Which parts should be included?</p>'}
                        <label style="${labelStyle}">
                            <input type="checkbox" id="emailOpt_titlePage" checked style="${checkboxStyle}">
                            <span><strong>Title Page</strong> <span style="color: #64748b;">(Overview)</span></span>
                        </label>
                        <label style="${labelStyle}">
                            <input type="checkbox" id="emailOpt_massParts" checked style="${checkboxStyle}">
                            <span><strong>Acclamations</strong>${!hasPieces ? ' <span style="color: #64748b;">(Kyrie, Gloria, Holy, Mystery, Amen, Agnus)</span>' : ''}</span>
                        </label>
                        <label style="${labelStyle}">
                            <input type="checkbox" id="emailOpt_choirParts" style="${checkboxStyle}">
                            <span><strong>Choir Parts</strong> <span style="color: #64748b;">(Octavo)</span></span>
                        </label>
                        <div style="border-top: 1px solid rgba(0,0,0,0.06); margin: 8px 0 6px;"></div>
                        <div>
                            <div style="font-size: 0.8rem; color: #64748b; margin-bottom: 4px;">Email Template</div>
                            <select id="emailOpt_template" style="width: 100%; padding: 7px 10px; border-radius: 6px; font-size: 0.85rem; background: rgba(0,0,0,0.06); color: #1e293b; border: 1px solid rgba(0,0,0,0.10); cursor: pointer; outline: none;">
                                <option value="cantor" style="background: #ffffff;">Cantor</option>
                                <option value="oneanddone" style="background: #ffffff;">One &amp; Done Choir</option>
                            </select>
                        </div>
                    </div>
                    ${hasPieces ? `
                    <div style="flex: 1; max-height: 420px; overflow-y: auto; padding: 12px 16px; min-width: 0;">
                        <div style="${sectionTitle}">Music Pieces</div>
                        ${piecesHtml}
                    </div>` : ''}
                </div>
                <div style="display: flex; justify-content: flex-end; gap: 10px; padding: 12px 20px 16px; border-top: 1px solid rgba(0,0,0,0.06);">
                    <button type="button" data-action="cancel" style="
                        padding: 8px 18px; border-radius: 6px; font-size: 0.9rem; font-weight: 500;
                        cursor: pointer; border: none; background: rgba(0,0,0,0.08); color: #334155;
                        transition: background 0.15s ease;
                    ">Cancel</button>
                    <button type="button" data-action="confirm" style="
                        padding: 8px 18px; border-radius: 6px; font-size: 0.9rem; font-weight: 500;
                        cursor: pointer; border: none; background: var(--brand-gold); color: white;
                        transition: background 0.15s ease;
                    ">Continue</button>
                </div>
            </div>
        `;

        const inner = dlg.querySelector('[role="dialog"]');
        const close = (result) => {
            dlg.style.opacity = '0';
            inner.style.transform = 'scale(0.95)';
            setTimeout(() => {
                if (dlg.open) dlg.close();
                dlg.remove();
                resolve(result);
            }, 150);
        };

        // --- Coupling logic between group checkboxes and individual pieces ---
        if (hasPieces) {
            const accCb = dlg.querySelector('#emailOpt_massParts');
            const allPieceCbs = dlg.querySelectorAll('input[data-field]');
            const accPieceCbs = Array.from(allPieceCbs).filter(cb =>
                pieces.find(p => p.fieldKey === cb.dataset.field)?.isAcclamation
            );

            function updateAccState() {
                if (accPieceCbs.length === 0) return;
                const checkedCount = accPieceCbs.filter(cb => cb.checked).length;
                if (checkedCount === 0) {
                    accCb.checked = false;
                    accCb.indeterminate = false;
                } else if (checkedCount === accPieceCbs.length) {
                    accCb.checked = true;
                    accCb.indeterminate = false;
                } else {
                    accCb.checked = false;
                    accCb.indeterminate = true;
                }
            }

            // Acclamations checkbox → toggle all acclamation pieces
            accCb.addEventListener('change', () => {
                accPieceCbs.forEach(cb => { cb.checked = accCb.checked; });
                accCb.indeterminate = false;
            });

            // Individual acclamation pieces → update Acclamations checkbox
            accPieceCbs.forEach(cb => {
                cb.addEventListener('change', updateAccState);
            });
        }

        dlg.querySelector('[data-action="cancel"]').onclick = () => close(null);
        dlg.querySelector('[data-action="confirm"]').onclick = () => {
            // Collect individually unchecked pieces
            const excludedFields = hasPieces
                ? Array.from(dlg.querySelectorAll('input[data-field]'))
                    .filter(cb => !cb.checked)
                    .map(cb => cb.dataset.field)
                : [];

            close({
                includeMassParts: true,
                includeChoirPiece: true,
                includeChoirSettings: dlg.querySelector('#emailOpt_choirParts').checked,
                includeTitlePage: dlg.querySelector('#emailOpt_titlePage').checked,
                excludedFields,
                emailTemplate: dlg.querySelector('#emailOpt_template').value
            });
        };
        dlg.addEventListener('cancel', (e) => { e.preventDefault(); close(null); });

        // Hide native ::backdrop (cannot be styled inline)
        if (!document.getElementById('email-opts-backdrop-style')) {
            const s = document.createElement('style');
            s.id = 'email-opts-backdrop-style';
            s.textContent = 'dialog.email-opts-dlg::backdrop{background:transparent}';
            document.head.appendChild(s);
        }
        dlg.classList.add('email-opts-dlg');

        document.body.appendChild(dlg);
        dlg.showModal();
        requestAnimationFrame(() => {
            dlg.style.opacity = '1';
            inner.style.transform = 'scale(1)';
            dlg.querySelector('[data-action="confirm"]').focus();
        });
    });
}

behaviorRegistry['cantor-email'] = {
    label: 'Cantor Email',
    description: 'Send PDF email to cantor with optional mass-parts filter',
    hasButton: true,
    defaultPosition: 'footer',
    params: {
        showOptions: { type: 'boolean', default: true }
    },
    async init(ctx) {
        const btnId = `btn${capitalize(ctx.prefix)}Email`;
        const btn = ctx.dlg.querySelector(`#${btnId}`);
        if (!btn) return;

        btn.onclick = async () => {
            // Kein „PDF Email Options"-Dialog mehr: ein Klick generiert alle Rollen-Versionen
            // (Cantor-Melodie für die Mail; Choir + Organist als ServiceScores für App/Web)
            // und öffnet direkt das Mail-Modal mit der Cantor-Version.
            const musicFields = buildMusicFieldsFromLayout(ctx.layout);
            btn.disabled = true;
            btn.textContent = 'Generating…';
            const ov = showGenerateProgress('Preparing sheet music…');
            try {
                const { prepareAndShowCantorEmail } = await import('/modale/ServiceMailHelper.js');
                const context = `${ctx.prefix}_cantor`;
                await prepareAndShowCantorEmail(ctx.service, musicFields, ctx.record, {
                    context,
                    onProgress: (txt, pct) => ov.update(txt, pct),
                    // Choir/Organist entstehen erst im Hintergrund — danach den Klammer-Zaehler
                    // nachziehen, aber nur wenn noch DERSELBE Dienst offen ist.
                    onScoresPersisted: async () => {
                        try {
                            const occBtn = ctx.dlg.querySelector(`#${ctx.prefix}OccFilesBtn`);
                            if (!occBtn) return;
                            const mod = await import('/src/core/ModalLayoutRenderer.js');
                            if (String(mod.currentService?.id ?? '') !== String(ctx.service?.id ?? '')) return;
                            await mod.refreshOccBtnCount(occBtn);
                        } catch (refreshErr) {
                            logger.warn('[CantorEmail] Klammer-Zaehler nicht aktualisiert', refreshErr);
                        }
                    }
                    // Nur an die Kantoren, keine Kopie an Musikdirektor/Absender (ServiceMailHelper.js)
                });
            } catch (e) {
                logger.error('CantorEmail failed', e);
                notify.error('Could not prepare PDF');
            } finally {
                ov.close();
                btn.disabled = false;
                btn.textContent = '\u{1F4C4} PDF for Musicians';
            }
        };
    }
};

// Generiert & speichert alle Rollen-PDFs (Cantor/Choir/Organist) DIREKT als ServiceScores,
// ohne das E-Mail-Modal — überschreibt immer (force). Für App/Web ohne Mailversand.
behaviorRegistry['generate-scores'] = {
    label: 'Generate PDFs',
    description: 'Generate & save all role PDFs (cantor/choir/organist) directly, without email — always overwrites',
    hasButton: true,
    defaultPosition: 'footer',
    params: {},
    async init(ctx) {
        const btnId = `btn${capitalize(ctx.prefix)}GenScores`;
        const btn = ctx.dlg.querySelector(`#${btnId}`);
        if (!btn || ctx.isViewOnly) return;

        const label = '\u{1F501} Generate PDFs';
        btn.onclick = async () => {
            const musicFields = buildMusicFieldsFromLayout(ctx.layout);
            btn.disabled = true;
            btn.textContent = 'Generating…';
            const ov = showGenerateProgress('Preparing sheet music…');
            try {
                const { generateServiceScoresDirect } = await import('/modale/ServiceMailHelper.js');
                const { roles, missing } = await generateServiceScoresDirect(ctx.service, musicFields, ctx.record, {
                    onProgress: (txt, pct) => ov.update(txt, pct)
                });
                ov.close();
                if (!roles.length) {
                    notify.warning('No PDFs generated — no sheet music found.');
                } else if (missing.length) {
                    notify.warning(`Generated: ${roles.join(', ')}. Missing files: ${missing.join(', ')}`);
                } else {
                    notify.success(`PDFs generated & saved: ${roles.join(', ')}`);
                }

                // Klammer-Zaehler sofort nachziehen: die neuen Rollen-PDFs haengen am Dienst,
                // sonst sieht der Nutzer die neue Anzahl erst beim Oeffnen der Anhaenge.
                try {
                    const occBtn = ctx.dlg.querySelector(`#${ctx.prefix}OccFilesBtn`);
                    if (occBtn) {
                        const { refreshOccBtnCount } = await import('/src/core/ModalLayoutRenderer.js');
                        await refreshOccBtnCount(occBtn);
                    }
                } catch (refreshErr) {
                    logger.warn('[GenerateScores] Klammer-Zaehler nicht aktualisiert', refreshErr);
                }
            } catch (e) {
                ov.close();
                logger.error('GenerateScores failed', e);
                notify.error(e.message || 'Could not generate PDFs');
            } finally {
                btn.disabled = false;
                btn.textContent = label;
            }
        };
    }
};

// ============================================================
// 3b. COUPLE EMAIL (Wedding / generic)
// ============================================================
behaviorRegistry['couple-email'] = {
    label: 'Email Couple',
    description: 'Send email to couple using email addresses from the Email field',
    hasButton: true,
    defaultPosition: 'footer',
    params: {},
    async init(ctx) {
        const btnId = `btn${capitalize(ctx.prefix)}CoupleEmail`;
        const btn = ctx.dlg.querySelector(`#${btnId}`) || ctx.dlg.querySelector('[data-behavior="couple-email"]');
        if (!btn || ctx.isViewOnly) return;

        btn.onclick = async () => {
            // Read email addresses from the textarea in the dialog (live value) or from record
            const emailTextarea = ctx.dlg.querySelector('[data-db-key="Email"]');
            const rawEmails = (emailTextarea ? emailTextarea.value : (ctx.record.Email || ctx.record.fields?.Email || '')).trim();

            if (!rawEmails) {
                notify.warning('No email address entered. Please fill in the Email field first.');
                return;
            }

            // Parse comma- or newline-separated addresses
            const addresses = rawEmails
                .split(/[,;\n]+/)
                .map(e => e.trim())
                .filter(e => e && e.includes('@'));

            if (addresses.length === 0) {
                notify.warning('No valid email addresses found.');
                return;
            }

            btn.disabled = true;
            btn.textContent = 'Preparing...';
            try {
                const { configService } = await import('/src/core/config-service.js');
                const { resolveTemplateId } = await import('/modale/ServiceMailHelper.js');
                const { showEmailModal } = await import('/modale/Email.js');

                // Resolve template: context = "{prefix}_couple"
                const context = `${ctx.prefix}_couple`;
                const templateId = resolveTemplateId(context, 'wedding_contact');

                // Load template content
                const churchName = configService.get('church_full_name', configService.get('church_name', 'our parish'));
                // Eingebauter Notnagel — die gepflegte Fassung steht in den Einstellungen
                // (Email Templates → „Wedding Initial Contact"), siehe email_wedding_contact_body.
                const defaultTemplate = {
                    subject: `Wedding Music at ${churchName}`,
                    body: `Hello {coupleName}!<br><br>Thank you so much for reaching out to me — and congratulations! I look forward to helping you plan the music for your wedding liturgy!<br><br>Please go to our website where you will be able to see information about our wedding music guidelines. There are two forms that will send me your information and music choices. You can also let me know which cantor/singer you prefer by listening. Once you make your choices, I will also help you create your worship aid/program.<br><br>Aside from the two forms, please continue to use this email thread so that I can keep track of all your details and not confuse you with another wedding couple!<br><br>Blessings!<br>{userName}`
                };

                const subjectTemplate = configService.get(`email_${templateId}_subject`, defaultTemplate.subject);
                const bodyTemplate = configService.get(`email_${templateId}_body`, defaultTemplate.body);

                // Replace placeholders
                const serviceDate = ctx.record.Datum || ctx.record.fields?.Datum || '';
                const serviceTime = ctx.record.Zeit || ctx.record.fields?.Zeit || '';
                const userName = configService.get('admin_signature', configService.get('music_director_name', ''));
                const adminEmail = configService.get('admin_email', '');

                const replacePlaceholders = (tpl) => tpl
                    .replace(/\{serviceDate\}/g, serviceDate)
                    .replace(/\{serviceTime\}/g, serviceTime)
                    .replace(/\{userName\}/g, userName)
                    .replace(/\{adminEmail\}/g, adminEmail);

                const subject = replacePlaceholders(subjectTemplate);
                const bodyText = replacePlaceholders(bodyTemplate);

                const recipients = addresses.map(email => ({ name: email.split('@')[0], email }));
                const webhookUrl = configService.get('kantor_webhook');

                await showEmailModal({
                    recipients,
                    subject,
                    bodyText,
                    webhookUrl,
                    customData: { StatusHook: 'OnlyMail' }
                });
            } catch (e) {
                logger.error('CoupleEmail failed', e);
                notify.error('Could not prepare email');
            } finally {
                btn.disabled = false;
                btn.textContent = '✉️ Email Couple';
            }
        };
    }
};

// ============================================================
// 4. ORGANIST EMAIL
// ============================================================
behaviorRegistry['organist-email'] = {
    label: 'Organist Email',
    description: 'Send email to organist',
    hasButton: true,
    defaultPosition: 'footer',
    params: {},
    async init(ctx) {
        const btnId = `btn${capitalize(ctx.prefix)}OrganistEmail`;
        const btn = ctx.dlg.querySelector(`#${btnId}`);
        if (!btn) return;

        btn.onclick = async () => {
            btn.disabled = true;
            btn.textContent = 'Preparing...';
            try {
                const { prepareAndShowOrganistEmail } = await import('/modale/ServiceMailHelper.js');
                const musicFields = buildMusicFieldsFromLayout(ctx.layout);
                const context = `${ctx.prefix}_organist`;
                await prepareAndShowOrganistEmail(ctx.service, musicFields, ctx.record, { context });
            } catch (e) {
                logger.error('OrganistEmail failed', e);
                notify.error('Could not prepare email');
            } finally {
                btn.disabled = false;
                btn.textContent = '\u{1F4E7} Email Organist';
            }
        };
    }
};

