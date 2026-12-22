/**
 * /modale/ReAnalyzeArchive.js
 *
 * "Mit KI neu analysieren" — re-runs the book-upload sheet-music analysis
 * (api/ai-sheet-analyze.php) on the PDF already attached to an archive entry,
 * shows a review overlay where every recognized value is EDITABLE, and writes
 * the ticked values back into the modal's edit form (saved by the modal's Save).
 *
 * Für occasion-fähige Einträge (Choir 1, HymnTune 4, Psalm 5) wird zusätzlich
 * vorgeschlagen, zu welchen SONNTAGEN/Anlässen im liturgischen Jahreskreis das
 * Stück passt (api/occasion-suggest.php → analyze/apply, Tabelle
 * WorkLiturgicalOccasion) — statt der generischen "Liturgical Use"-Tags.
 * Hymn Tunes bekommen so per KI einen Vorschlag, an welchen Sonntagen es Sinn
 * ergibt, das Stück zu singen.
 *
 * Aufruf (aus ModalLayoutRenderer.showArchiveDetail):
 *   openReAnalyzeArchive({ modal, record, workId, prefix, files, fileTypesData,
 *                          worksData, composerData, setEditMode });
 */

import { modalManager } from '/src/components/modal-manager.js';
import { notify } from '/src/core/notifications.js';
import { logger } from '/src/core/logger.js';
import { escapeHtml } from '/src/core/utils.js';

// Kategorien, die liturgische Anlässe (WorkLiturgicalOccasion) tragen dürfen —
// muss mit OCCASION_CATEGORIES in api/occasion-suggest.php übereinstimmen:
// Choir (1) + HymnTune (4) + Psalm (5).
const OCCASION_CATEGORIES = [1, 4, 5];

// Scalar fields: extracted-key → edit element in the archive modal.
// `type:'select'` mirrors the modal's <select> options so the value stays editable.
const FIELDS = [
    { key: 'title',      label: 'Title',      sel: '#dm-title',           type: 'text' },
    { key: 'composer',   label: 'Composer',   sel: '#dm-composer',        type: 'select', match: 'fuzzy' },
    { key: 'difficulty', label: 'Difficulty', sel: '#dm-diff',            type: 'select', match: 'map',
      map: { easy: '1', medium: '2', hard: '3', '1': '1', '2': '2', '3': '3' } },
    { key: 'language',   label: 'Language',   sel: '#dm-lang',            type: 'select', match: 'fuzzy' },
    { key: 'voicing',    label: 'Voicing',    sel: '#dm-instrumentation', type: 'text' },
];

const norm = (s) => String(s ?? '')
    .toLowerCase()
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9 ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/** Find the <option> whose text best matches `target` by shared word tokens. */
function fuzzyOptionValue(selectEl, target) {
    const want = new Set(norm(target).split(' ').filter(t => t.length >= 3));
    if (!want.size) return null;
    let best = null, bestScore = 0;
    for (const opt of selectEl.options) {
        if (!opt.value) continue;
        const have = norm(opt.textContent);
        let score = 0;
        for (const tok of want) if (have.includes(tok)) score++;
        if (score > bestScore) { bestScore = score; best = opt; }
    }
    return bestScore > 0 ? best.value : null;
}

function tokenSim(a, b) {
    const ta = new Set(norm(a).split(' ').filter(Boolean));
    const tb = new Set(norm(b).split(' ').filter(Boolean));
    if (!ta.size || !tb.size) return 0;
    let inter = 0;
    for (const t of ta) if (tb.has(t)) inter++;
    return inter / (ta.size + tb.size - inter);
}

function composerName(work, composerData) {
    const c = (composerData || []).find(x => String(x.ComposerID) === String(work.ComposerID));
    if (!c) return '';
    const l = (c.LastName || '').trim(), f = (c.FirstName || '').trim();
    return [l, f].filter(Boolean).join(', ');
}

/** Existing works whose Title (+composer) is equal/similar to the analyzed one. */
function findDuplicates(worksData, composerData, currentId, exTitle, exComposer) {
    const t = norm(exTitle);
    if (!t || t.length < 3) return [];
    const compTokens = new Set(norm(exComposer).split(' ').filter(w => w.length >= 3));
    const hits = [];
    for (const w of (worksData || [])) {
        if (String(w.WorksID ?? w.Id) === String(currentId)) continue;
        const wt = norm(w.Title);
        if (!wt) continue;
        const titleMatch = wt === t || wt.includes(t) || t.includes(wt) || tokenSim(wt, exTitle) >= 0.6;
        if (!titleMatch) continue;
        const cName = composerName(w, composerData);
        let compMatch = true;
        if (compTokens.size && cName) {
            const cn = norm(cName);
            compMatch = [...compTokens].some(tok => cn.includes(tok));
        }
        if (!compMatch) continue;
        hits.push({ title: w.Title || '', composer: cName });
        if (hits.length >= 5) break;
    }
    return hits;
}

function pickScorePdf(files, fileTypesData) {
    const pdfs = files.filter(f => (f.FileName || '').toLowerCase().endsWith('.pdf'));
    if (!pdfs.length) return null;
    const typeName = (f) => {
        const ft = (fileTypesData || []).find(t => String(t.TypeID ?? t.id) === String(f.FileTypes));
        return (ft?.Type || f.FileType || '').toLowerCase();
    };
    const preferred = pdfs.find(f => /noten|partitur|score|chor|octavo/.test(typeName(f)));
    return preferred || pdfs[0];
}

const esc = escapeHtml;

export async function openReAnalyzeArchive({ modal, record, workId, prefix, files, fileTypesData, worksData, composerData, setEditMode }) {
    const file = pickScorePdf(files, fileTypesData);
    if (!file) { notify.warning('No PDF found on this entry.'); return; }
    const isOccasion = OCCASION_CATEGORIES.includes(Number(record?.CategoryID));

    document.getElementById('reanalyze-overlay')?.remove();
    const overlay = document.createElement('div');
    overlay.id = 'reanalyze-overlay';
    overlay.className = 'modal reanalyze-modal';
    overlay.innerHTML = `
        <div class="reana-box">
            <div class="reana-header">
                <h3>\u{1FA84} Re-analyze</h3>
                <button class="close-btn" aria-label="Close">&times;</button>
            </div>
            <div class="reana-body" id="reana-body">
                <div class="reana-loading">Claude is analyzing “${esc(file.FileName)}” …</div>
            </div>
            <div class="reana-footer">
                <button class="btn ghost btn-cancel">Cancel</button>
                <button class="btn primary btn-apply" disabled>Apply selection</button>
            </div>
        </div>
        ${STYLE}`;
    document.body.appendChild(overlay);

    const close = () => modalManager.close(overlay);
    modalManager.open(overlay, { closeOnBackdrop: true, closeOnEsc: true, onClose: el => el.remove() });
    overlay.querySelector('.close-btn').onclick = close;
    overlay.querySelector('.btn-cancel').onclick = close;

    const body = overlay.querySelector('#reana-body');
    const applyBtn = overlay.querySelector('.btn-apply');

    // Scalar apply-plan: each entry reads its editable control on apply.
    const scalarPlan = [];   // { checkbox, control, target, type }
    let occApply = null;     // async () => POST occasion-suggest apply  (choir only)

    try {
        // 1. Fetch the attached PDF and feed it to the same analyzer as the book upload.
        const dlUrl = `/src/server/download.php?worksId=${encodeURIComponent(workId)}&file=${encodeURIComponent(file.FileName)}`;
        const blob = await (await fetch(dlUrl)).blob();
        const fd = new FormData();
        fd.append('file', blob, file.FileName);
        const aResp = await fetch('/api/ai-sheet-analyze.php', { method: 'POST', body: fd });
        const aData = await aResp.json();
        if (!aResp.ok) throw new Error(aData.error || `HTTP ${aResp.status}`);
        const ex = aData.extracted || {};

        const sections = [];

        // 2. Duplicate warning.
        const dups = findDuplicates(worksData, composerData, workId, ex.title, ex.composer);
        if (dups.length) {
            sections.push(`
                <div class="reana-dup">
                    <strong>⚠️ Possible duplicate</strong>
                    <div class="reana-dup-sub">“${esc(ex.title || '')}”${ex.composer ? ' – ' + esc(ex.composer) : ''} is similar to existing entries:</div>
                    <ul>${dups.map(d => `<li>${esc(d.title)}${d.composer ? ' <span class="reana-dup-comp">(' + esc(d.composer) + ')</span>' : ''}</li>`).join('')}</ul>
                </div>`);
        }

        // 3. Scalar fields — editable controls, only those present in this layout.
        const fieldRows = [];
        FIELDS.forEach((f, idx) => {
            const el = modal.querySelector(f.sel);
            const raw = ex[f.key];
            if (!el || raw == null || raw === '') return;

            const id = `reana-f-${idx}`;
            let controlHtml, resolveValue, curLabel, suggestedVal;

            if (f.type === 'text') {
                curLabel = (el.value || '').trim();
                suggestedVal = String(raw).trim();
                controlHtml = `<input type="text" class="reana-input" id="${id}-ctl" value="${esc(suggestedVal)}">`;
                resolveValue = (ctl) => ctl.value.trim();
            } else {
                // select: mirror the modal's options, pre-select the resolved match.
                curLabel = (el.options[el.selectedIndex]?.textContent || '').trim();
                let pre = null;
                if (f.match === 'map') pre = f.map[String(raw).toLowerCase()] || null;
                else pre = fuzzyOptionValue(el, raw);
                suggestedVal = pre;
                const opts = [...el.options].map(o =>
                    `<option value="${esc(o.value)}"${String(o.value) === String(pre ?? el.value) ? ' selected' : ''}>${esc(o.textContent)}</option>`
                ).join('');
                controlHtml = `<select class="reana-input" id="${id}-ctl">${opts}</select>`;
                resolveValue = (ctl) => ctl.value;
            }

            const detectedLabel = f.type === 'text'
                ? suggestedVal
                : (suggestedVal != null ? (el.querySelector(`option[value="${CSS.escape(String(suggestedVal))}"]`)?.textContent || suggestedVal) : '—');
            const differs = norm(detectedLabel) !== norm(curLabel);

            fieldRows.push(`
                <div class="reana-row">
                    <input type="checkbox" id="${id}" ${differs ? 'checked' : ''}>
                    <div class="reana-field">
                        <div class="reana-flabel">${esc(f.label)} <span class="reana-cur">(current: ${esc(curLabel || '—')})</span></div>
                        ${controlHtml}
                    </div>
                </div>`);
            scalarPlan.push({ checkbox: id, ctlId: `${id}-ctl`, target: el, resolveValue });
        });
        if (fieldRows.length) {
            sections.push(`<div class="reana-sec"><div class="reana-sec-h">Detected Fields</div>${fieldRows.join('')}</div>`);
        }

        // 4a. Occasion-eligible (Choir/HymnTune/Psalm) → liturgical-year Sundays
        //     via occasion-suggest (replaces tags).
        if (isOccasion) {
            sections.push(`<div class="reana-sec" id="reana-occ-sec">
                <div class="reana-sec-h">Liturgical Year — matching Sundays / occasions</div>
                <div class="reana-occ-loading">Matching lyrics against the Sunday readings (A/B/C) …</div>
            </div>`);
        }
        // 4b. Non-occasion categories → keep generic Liturgical-Use tags.
        let tagPlan = null;
        if (!isOccasion) {
            const tagWrap = modal.querySelector('#dm-tags');
            const wantTags = Array.isArray(ex.liturgical_use) ? ex.liturgical_use : [];
            if (tagWrap && wantTags.length) {
                const tagEls = [...tagWrap.querySelectorAll(`.${prefix}-tag`)];
                const matched = [];
                wantTags.forEach(name => {
                    const wn = norm(name);
                    const hit = tagEls.find(t => norm(t.textContent).includes(wn) && !t.classList.contains('active'));
                    if (hit && !matched.includes(hit)) matched.push(hit);
                });
                if (matched.length) {
                    sections.push(`
                        <div class="reana-sec">
                            <div class="reana-row">
                                <input type="checkbox" id="reana-tags" checked>
                                <label class="reana-field" for="reana-tags">
                                    <div class="reana-flabel">Liturgical Use</div>
                                    <div class="reana-change"><span class="reana-arrow">+</span>
                                        <span class="reana-new">${matched.map(t => esc(t.textContent.trim())).join(', ')}</span></div>
                                </label>
                            </div>
                        </div>`);
                    tagPlan = { checkbox: 'reana-tags', apply: () => matched.forEach(t => t.classList.add('active')) };
                }
            }
        }

        // 5. Render.
        body.innerHTML = sections.join('') ||
            `<div class="reana-empty">No suggestions detected.</div>`;
        applyBtn.disabled = !(scalarPlan.length || tagPlan || isOccasion);

        // 6. Wire scalar checkbox auto-tick when the user edits a control.
        scalarPlan.forEach(pl => {
            const ctl = overlay.querySelector(`#${pl.ctlId}`);
            const cb = overlay.querySelector(`#${pl.checkbox}`);
            if (ctl && cb) ctl.addEventListener('input', () => { cb.checked = true; });
        });
        if (tagPlan) {
            scalarPlan.push({ checkbox: tagPlan.checkbox, apply: tagPlan.apply });
        }

        // 7. Occasion-eligible: load Sunday suggestions + catalog editor (async).
        if (isOccasion) {
            occApply = await setupOccasions(overlay, workId);
        }
    } catch (e) {
        logger.error('[ReAnalyze] failed:', e);
        body.innerHTML = `<div class="reana-error">Analysis failed: ${esc(e.message)}</div>`;
        applyBtn.disabled = true;
    }

    applyBtn.onclick = async () => {
        let n = 0;
        // Switch the modal into edit mode only if a field/tag will actually be written.
        const willWrite = scalarPlan.some(pl => overlay.querySelector(`#${pl.checkbox}`)?.checked);
        if (willWrite) setEditMode?.(true);
        scalarPlan.forEach(pl => {
            const cb = overlay.querySelector(`#${pl.checkbox}`);
            if (!cb || !cb.checked) return;
            if (pl.apply) { pl.apply(); n++; return; }
            const ctl = overlay.querySelector(`#${pl.ctlId}`);
            if (ctl && pl.target) {
                pl.target.value = pl.resolveValue(ctl);
                pl.target.dispatchEvent(new Event('change', { bubbles: true }));
                n++;
            }
        });
        // Choir occasions → WorkLiturgicalOccasion via apply endpoint.
        let occSaved = 0;
        if (occApply) {
            try { occSaved = await occApply(); }
            catch (err) { logger.error('[ReAnalyze] occasion apply failed', err); notify.error('Failed to save occasions.'); }
        }
        close();
        const parts = [];
        if (n) parts.push(`${n} field(s)`);
        if (occSaved) parts.push(`${occSaved} occasion(s) saved`);
        if (n) notify.success(`${parts.join(' · ')} — please review and Save.`);
        else if (occSaved) notify.success(parts.join(' · '));
        else notify.info('Nothing selected.');
    };
}

/**
 * Loads Sunday/occasion suggestions for a choir work + a catalog dropdown to add
 * more, and returns an apply() that POSTs the ticked occasions to the backend.
 */
async function setupOccasions(overlay, workId) {
    const sec = overlay.querySelector('#reana-occ-sec');
    if (!sec) return null;
    const loading = sec.querySelector('.reana-occ-loading');

    // Run analysis + load catalog in parallel.
    const [aRes, cRes] = await Promise.allSettled([
        fetch('/api/occasion-suggest.php', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'analyze', work_id: workId, force: true }),
        }).then(r => r.json()),
        fetch('/api/occasion-suggest.php?action=occasions').then(r => r.json()),
    ]);

    if (loading) loading.remove();

    let suggestions = [];
    let lyrics = null;
    if (aRes.status === 'fulfilled' && !aRes.value?.error) {
        suggestions = Array.isArray(aRes.value.suggestions) ? aRes.value.suggestions : [];
        lyrics = aRes.value.lyrics || null;
    } else {
        sec.insertAdjacentHTML('beforeend',
            `<div class="reana-unres">Occasion analysis failed — you can assign occasions manually below.</div>`);
    }
    const catalog = (cRes.status === 'fulfilled' && Array.isArray(cRes.value?.occasions)) ? cRes.value.occasions : [];

    const labelFor = (key, cycle) => {
        const c = catalog.find(o => o.key === key);
        const base = c?.label || key;
        return cycle ? `${base} (Year ${cycle})` : base;
    };

    // Render suggestion rows.
    const list = document.createElement('div');
    list.className = 'reana-occ-list';
    const rowHtml = (s, idx, manual) => {
        const conf = (s.confidence || '').toLowerCase();
        const checked = manual || conf === 'high' || conf === 'medium';
        const confBadge = conf ? `<span class="reana-conf reana-conf-${conf}">${conf}</span>` : '';
        return `
            <div class="reana-row reana-occ-row" data-occ='${esc(JSON.stringify({ occasion_key: s.occasion_key, cycle: s.cycle || null, confidence: s.confidence || null, reason: s.reason || '', source: manual ? 'manual' : 'ai' }))}'>
                <input type="checkbox" id="reana-occ-${idx}" ${checked ? 'checked' : ''}>
                <label class="reana-field" for="reana-occ-${idx}">
                    <div class="reana-flabel">${esc(labelFor(s.occasion_key, s.cycle))} ${confBadge}${manual ? '<span class="reana-conf reana-conf-manual">manual</span>' : ''}</div>
                    ${s.reason ? `<div class="reana-occ-reason">${esc(s.reason)}</div>` : ''}
                </label>
            </div>`;
    };
    let occIdx = 0;
    list.innerHTML = suggestions.map(s => rowHtml(s, occIdx++, false)).join('')
        || `<div class="reana-empty-sm">No automatic suggestions — please assign manually below.</div>`;
    sec.appendChild(list);

    // Show the lyrics the analyzer used — especially when freshly found online.
    if (lyrics && (lyrics.text || lyrics.origin)) {
        const originLabel = lyrics.origin === 'web' ? '🌐 found online'
            : lyrics.origin === 'archive' ? 'from archive'
            : 'no lyrics found';
        const srcLink = (lyrics.origin === 'web' && lyrics.source_url)
            ? ` · <a href="${esc(lyrics.source_url)}" target="_blank" rel="noopener">Source</a>` : '';
        if (lyrics.text && lyrics.text.trim()) {
            const open = lyrics.origin === 'web' ? ' open' : '';
            sec.insertAdjacentHTML('beforeend', `
                <details class="reana-lyrics"${open}>
                    <summary>Lyrics (${esc(originLabel)})${srcLink}</summary>
                    <pre class="reana-lyrics-text">${esc(lyrics.text.trim())}</pre>
                </details>`);
        } else {
            sec.insertAdjacentHTML('beforeend', `<div class="reana-occ-note">${esc(originLabel)} — suggestions based on metadata only.</div>`);
        }
    }

    // "Add occasion" picker (grouped catalog).
    if (catalog.length) {
        const groups = {};
        catalog.forEach(o => { (groups[o.group] ||= []).push(o); });
        const optgroups = Object.entries(groups).map(([g, items]) =>
            `<optgroup label="${esc(g)}">${items.map(o => `<option value="${esc(o.key)}">${esc(o.label)}</option>`).join('')}</optgroup>`
        ).join('');
        const adder = document.createElement('div');
        adder.className = 'reana-occ-add';
        adder.innerHTML = `
            <select class="reana-input reana-occ-pick"><option value="">+ Add occasion …</option>${optgroups}</select>
            <select class="reana-input reana-occ-cycle"><option value="">All years</option><option value="A">Year A</option><option value="B">Year B</option><option value="C">Year C</option></select>
            <button type="button" class="btn ghost reana-occ-addbtn">Add</button>`;
        sec.appendChild(adder);
        const pick = adder.querySelector('.reana-occ-pick');
        const cyc = adder.querySelector('.reana-occ-cycle');
        adder.querySelector('.reana-occ-addbtn').onclick = () => {
            const key = pick.value;
            if (!key) return;
            const empty = list.querySelector('.reana-empty-sm');
            if (empty) empty.remove();
            list.insertAdjacentHTML('beforeend',
                rowHtml({ occasion_key: key, cycle: cyc.value || null, confidence: null, reason: '' }, occIdx++, true));
            pick.value = ''; cyc.value = '';
        };
    }

    // Return apply(): collect ticked rows → POST.
    return async () => {
        const occs = [];
        list.querySelectorAll('.reana-occ-row').forEach(row => {
            const cb = row.querySelector('input[type=checkbox]');
            if (!cb || !cb.checked) return;
            try { occs.push(JSON.parse(row.dataset.occ)); } catch {}
        });
        if (!occs.length) return 0;
        const r = await fetch('/api/occasion-suggest.php', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'apply', work_id: workId, occasions: occs }),
        });
        const d = await r.json();
        if (!r.ok || d.error) throw new Error(d.error || `HTTP ${r.status}`);
        window.dispatchEvent(new CustomEvent('worksData-updated', { detail: { WorksID: workId } }));
        return d.saved || 0;
    };
}

const STYLE = `<style>
    .reanalyze-modal { position:fixed; inset:0; z-index:10050; display:flex;
        align-items:center; justify-content:center; background:rgba(0,0,0,.5); }
    .reanalyze-modal .reana-box { background:#fff; border-radius:12px; width:min(640px,94vw);
        max-height:88vh; display:flex; flex-direction:column; box-shadow:0 18px 50px rgba(0,0,0,.3); }
    .reanalyze-modal .reana-header { display:flex; align-items:center; justify-content:space-between;
        padding:14px 18px; border-bottom:1px solid #eee; }
    .reanalyze-modal .reana-header h3 { margin:0; font-size:17px; }
    .reanalyze-modal .close-btn { border:none; background:none; font-size:22px; cursor:pointer; color:#888; }
    .reanalyze-modal .reana-body { padding:16px 18px; overflow-y:auto; }
    .reanalyze-modal .reana-loading,
    .reanalyze-modal .reana-occ-loading { padding:18px 0; text-align:center; color:#6b7280; }
    .reanalyze-modal .reana-sec { margin-bottom:16px; }
    .reanalyze-modal .reana-sec-h { font-size:12px; font-weight:700; text-transform:uppercase;
        letter-spacing:.04em; color:#6b7280; margin:0 0 8px; border-bottom:1px solid #eee; padding-bottom:4px; }
    .reanalyze-modal .reana-row { display:flex; align-items:flex-start; gap:10px; padding:8px 0;
        border-top:1px solid #f4f4f4; }
    .reanalyze-modal .reana-row:first-child { border-top:none; }
    .reanalyze-modal .reana-row input[type=checkbox] { margin-top:9px; width:16px; height:16px; flex:0 0 auto; }
    .reanalyze-modal .reana-field { flex:1 1 auto; min-width:0; }
    .reanalyze-modal .reana-flabel { font-size:12px; font-weight:600; color:#374151; margin-bottom:3px; }
    .reanalyze-modal .reana-cur { font-weight:400; color:#9ca3af; }
    .reanalyze-modal .reana-input { width:100%; padding:6px 8px; border:1px solid #d1d5db; border-radius:6px;
        font-size:14px; background:#fff; box-sizing:border-box; }
    .reanalyze-modal .reana-occ-reason { font-size:12px; color:#6b7280; margin-top:2px; }
    .reanalyze-modal .reana-conf { display:inline-block; font-size:10px; font-weight:700; text-transform:uppercase;
        padding:1px 6px; border-radius:10px; margin-left:6px; vertical-align:middle; }
    .reanalyze-modal .reana-conf-high { background:#dcfce7; color:#166534; }
    .reanalyze-modal .reana-conf-medium { background:#fef9c3; color:#854d0e; }
    .reanalyze-modal .reana-conf-low { background:#fee2e2; color:#991b1b; }
    .reanalyze-modal .reana-conf-manual { background:#e0e7ff; color:#3730a3; }
    .reanalyze-modal .reana-occ-add { display:flex; gap:8px; margin-top:10px; flex-wrap:wrap; }
    .reanalyze-modal .reana-occ-add .reana-occ-pick { flex:2 1 200px; }
    .reanalyze-modal .reana-occ-add .reana-occ-cycle { flex:1 1 110px; }
    .reanalyze-modal .reana-occ-note { font-size:12px; color:#6b7280; margin-top:8px; font-style:italic; }
    .reanalyze-modal .reana-lyrics { margin-top:10px; border:1px solid #e5e7eb; border-radius:8px; background:#fafafa; }
    .reanalyze-modal .reana-lyrics > summary { cursor:pointer; padding:8px 12px; font-size:12px; font-weight:600;
        color:#374151; list-style:none; }
    .reanalyze-modal .reana-lyrics > summary a { color:#0f766e; }
    .reanalyze-modal .reana-lyrics-text { margin:0; padding:10px 12px; border-top:1px solid #e5e7eb; max-height:240px;
        overflow:auto; white-space:pre-wrap; font-family:inherit; font-size:13px; line-height:1.5; color:#374151; }
    .reanalyze-modal .reana-change { font-size:13px; }
    .reanalyze-modal .reana-arrow { color:#9ca3af; margin-right:5px; }
    .reanalyze-modal .reana-new { color:#0f766e; font-weight:600; }
    .reanalyze-modal .reana-unres { color:#b45309; font-size:12px; margin-top:6px; }
    .reanalyze-modal .reana-empty, .reanalyze-modal .reana-empty-sm { color:#6b7280; padding:14px 0; text-align:center; }
    .reanalyze-modal .reana-empty-sm { font-size:13px; padding:8px 0; }
    .reanalyze-modal .reana-dup { background:#fef3c7; border:1px solid #fcd34d; border-radius:8px;
        padding:10px 12px; margin-bottom:16px; font-size:13px; color:#92400e; }
    .reanalyze-modal .reana-dup-sub { margin:4px 0 6px; color:#7c5e10; }
    .reanalyze-modal .reana-dup ul { margin:0; padding-left:18px; }
    .reanalyze-modal .reana-dup li { margin:2px 0; }
    .reanalyze-modal .reana-dup-comp { color:#a16207; }
    .reanalyze-modal .reana-error { color:#b91c1c; padding:18px 0; text-align:center; }
    .reanalyze-modal .reana-footer { display:flex; justify-content:flex-end; gap:8px;
        padding:12px 18px; border-top:1px solid #eee; }
    .reanalyze-modal .reana-footer .btn { padding:8px 16px; border-radius:8px; border:1px solid #d1d5db;
        cursor:pointer; font-size:14px; background:#fff; }
    .reanalyze-modal .reana-footer .btn.primary { background:#0f766e; border-color:#0f766e; color:#fff; }
    .reanalyze-modal .reana-footer .btn.primary:disabled { opacity:.5; cursor:not-allowed; }
</style>`;
