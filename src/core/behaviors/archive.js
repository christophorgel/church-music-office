/**
 * src/core/behaviors/archive.js — alle archive-* Behaviors (Modal-Split #1).
 * Aus ModalBehaviors.js ausgelagert. Registrieren sich selbst.
 */
import { behaviorRegistry } from "/src/core/behavior-registry.js";
import { dataService } from "/src/core/data-service.js";
import { notify } from "/src/core/notifications.js";
import { logger } from "/src/core/logger.js";
import { modalManager } from "/src/components/modal-manager.js";
import { escapeHtml } from "/src/core/utils.js";
import { authService } from "/src/core/auth-service.js";
import { fileTypeKey } from "/src/core/file-type-names.js";
import { shortScoreFileLabel } from "/src/core/ModalArchiveCss.js";

/** lokaler HTML-Escape (Pendant zu _esc in ModalBehaviors.js). */
function _esc(s) { const d = document.createElement("div"); d.textContent = s || ""; return d.innerHTML; }


/** Mülleimer nur, wenn der Benutzer Werke dieser Kategorie löschen darf (Assistent: keine Orgelstücke) */
const mayDeleteWorkFiles = (worksId) => {
    const all = dataService.get('Works') || [];
    return authService.canDeleteWork(all.find(x => String(x.id ?? x.fields?.WorksID ?? x.WorksID) === String(worksId)), all);
};

// ============================================================
// 10. ARCHIVE: EDIT TOGGLE
// ============================================================
behaviorRegistry['archive-edit-toggle'] = {
    label: 'Edit Toggle',
    description: 'Toggle edit mode in archive detail modal',
    hasButton: false,
    init(ctx) {
        if (!ctx.isArchive) return;
        const btn = ctx.dlg.querySelector('.btn-edit');
        if (!btn) return;
        btn.onclick = () => {
            const isEdit = ctx.dlg.classList.contains('edit-mode');
            if (isEdit && ctx.leaveEditMode) ctx.leaveEditMode();   // speichert Geaendertes
            else ctx.setEditMode(!isEdit);
        };
    }
};

// ============================================================
// 11. ARCHIVE: DELETE
// ============================================================
behaviorRegistry['archive-delete'] = {
    label: 'Delete',
    description: 'Delete work from archive with confirmation',
    hasButton: false,
    async init(ctx) {
        if (!ctx.isArchive) return;
        const btn = ctx.dlg.querySelector('.btn-delete');
        if (!btn) return;
        // Admin-Ausnahme (z. B. Assistent: keine Orgelstücke löschen) — der Server sperrt ohnehin
        const cat = ctx.record?.CategoryID ?? ctx.record?.fields?.CategoryID;
        if (cat != null && !authService.canDeleteInCategory(cat)) { btn.hidden = true; return; }
        const { confirm } = await import('/src/core/confirmDialog.js');

        btn.onclick = async () => {
            // Sammelband: Untereintraege gehen mit. Die Zahl MUSS im Dialog stehen — ein Band wie
            // "Gotteslob (Farbe)" nimmt 550 Stuecke mit, rueckgaengig geht das nicht.
            const allWorks = dataService.get('Works') || [];
            const childCount = allWorks.filter(w => String(w.ParentWorkID) === String(ctx.workId)).length;
            const details = childCount > 0
                ? `This collection has ${childCount} sub-entr${childCount === 1 ? 'y' : 'ies'}. They will be deleted too, together with the linked PDFs. This cannot be undone.`
                : 'The linked PDFs are deleted too. This cannot be undone.';
            if (!await confirm({ message: `Delete "${ctx.record.Title}"?`, details, danger: true })) return;
            try {
                const res = await fetch(`/api/db-proxy.php?table=Works&id=${ctx.workId}`, { method: 'DELETE' });
                // Frueher ungeprueft: ein 403/500 lief als Erfolg durch, das Modal schloss sich und
                // der Eintrag verschwand nur aus dem lokalen Cache — in der DB stand er weiter.
                if (!res.ok) {
                    const err = await res.json().catch(() => ({}));
                    throw new Error(err.error || `HTTP ${res.status}`);
                }
                const result = await res.json().catch(() => ({}));
                // ALLE geloeschten IDs aus dem Cache, nicht nur der Band.
                const gone = new Set((result.deletedIds || [ctx.workId]).map(String));
                const updated = allWorks.filter(w =>
                    !gone.has(String(w.WorksID)) && !gone.has(String(w.Id))
                );
                dataService.setLocalData('Works', updated);
                window.dispatchEvent(new CustomEvent('worksData-deleted', { detail: { WorksID: ctx.workId } }));
                notify.success(gone.size > 1 ? `${gone.size} entries deleted` : 'Entry deleted');
                ctx.closeFn();
            } catch (error) {
                logger.error(`[${ctx.layout.badge}Detail] Delete error:`, error);
                notify.error(`Failed to delete: ${error.message}`);
            }
        };
    }
};

// ============================================================
// 12. ARCHIVE: PRINT LABEL
// ============================================================
behaviorRegistry['archive-print-label'] = {
    label: 'Print Label',
    description: 'Open print label modal for archive work',
    hasButton: false,
    init(ctx) {
        if (!ctx.isArchive) return;
        const btn = ctx.dlg.querySelector('.btn-print');
        if (!btn) return;

        btn.onclick = async () => {
            const { openPrintLabelModal } = await import('/modale/PrintLabel.js');
            const composerSelect = ctx.dlg.querySelector('#dm-composer');
            const c = composerSelect
                ? (ctx.composerData || []).find(x => String(x.ComposerID) === composerSelect.value)
                : null;
            let compName = '';
            if (c) {
                const l = (c.LastName || '').trim();
                const f = (c.FirstName || '').trim();
                compName = l && f && l !== 'Anonymous' ? `${l}, ${f}` : l || f;
            }
            const titleInput = ctx.dlg.querySelector('#dm-title');
            openPrintLabelModal(compName, titleInput ? titleInput.value : ctx.record.Title);
        };
    }
};

// ============================================================
// 12b. ARCHIVE: STÜCKE / ANALYSE (Sammelband)
// Früher ein eigener, einfacher „Convert to collection"-Dialog (analyze_toc synchron +
// promote_collection). Seit 13.09.2026 gibt es nur noch EINEN Weg: den Stück-Editor aus
// src/core/archive-completion/pieces-editor.js im Modus 'existing' —
// KI-Inhaltsverzeichnis als Hintergrund-Job, Seiten drehen/löschen, Pflichtfelder je Stück.
// Der Renderer stellt ihn als ctx.openPiecesEditor bereit (ModalArchiveCompletion.js).
// ============================================================
behaviorRegistry['archive-promote-collection'] = {
    label: 'Pieces / analyze',
    description: 'Opens the pieces editor (AI table of contents, split into pieces, rotate/delete pages) for a work with a score PDF',
    hasButton: false,
    init(ctx) {
        if (!ctx.isArchive || typeof ctx.openPiecesEditor !== 'function') return;
        if (!authService.canEditArchive()) return;
        const modal = ctx.dlg;
        const workId = ctx.workId;

        // Stück eines Sammelbands? → Band öffnen, nicht das Stück.
        if (ctx.getField(ctx.record, 'ParentWorkID')) return;
        // Noten-PDF vorhanden? (Aufnahmen/MIDI zählen nicht)
        const hasPdf = (ctx.filesData || []).some(f =>
            String(f.WorksID) === String(workId)
            && Number(f.FileTypes) !== 12 && Number(f.FileTypes) !== 14
            && String(f.FilePath || f.FileName || '').toLowerCase().endsWith('.pdf'));
        if (!hasPdf) return;

        const editBtn = modal.querySelector('.btn-edit');
        if (!editBtn || modal.querySelector('.btn-promote-collection')) return;
        const isAlbum = Number(ctx.getField(ctx.record, 'IsCollection')) === 1
            || (ctx.worksData || []).some(w => String(ctx.getField(w, 'ParentWorkID') || '') === String(workId));
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'hdr-btn btn-promote-collection edit-only';   // nur im Bearbeiten-Modus
        btn.title = isAlbum ? 'Edit pieces (pages, fields, AI table of contents)' : 'Analyze / split into pieces';
        btn.textContent = '📚';
        editBtn.insertAdjacentElement('beforebegin', btn);
        btn.onclick = () => ctx.openPiecesEditor();
    }
};

// ============================================================
// 13. ARCHIVE: DOCUMENTS
// ============================================================
behaviorRegistry['archive-documents'] = {
    label: 'Documents',
    description: 'Upload and view documents for archive work',
    hasButton: false,
    async init(ctx) {
        if (!ctx.isArchive) return;
        const p = ctx.prefix;
        const modal = ctx.dlg;
        const workId = ctx.workId;
        const layout = ctx.layout;
        const accentColor = ctx.accentColor || '#2196F3';

        // Auto-create missing FileTypes entries for allowedFileTypes from layout
        const allowedTypes = ctx.params?.allowedFileTypes || layout.allowedFileTypes || [];
        const ensureFileTypesExist = async (typeNames) => {
            if (!typeNames || typeNames.length === 0) return;
            const existing = new Set((ctx.fileTypesData || []).map(ft => ft.Type));
            const missing = typeNames.filter(t => !existing.has(t));
            for (const typeName of missing) {
                try {
                    const result = await dataService.create('FileTypes', { Type: typeName });
                    if (result?.id) {
                        ctx.fileTypesData.push({ TypeID: result.id, Type: typeName });
                    }
                } catch (e) {
                    logger.warn(`[archive-documents] Could not create FileType "${typeName}":`, e);
                }
            }
        };
        await ensureFileTypesExist(allowedTypes);

        // Resolve extra file types vom Works.Tags-Freitext des Records.
        // Lässt z.B. ein Choir-Stück mit Tag "communion" beim Upload "Melodie" anbieten,
        // auch wenn Melodie nicht in den statischen allowedFileTypes des Layouts steht.
        const resolveExtraTypesFromTags = () => {
            const extraMap = layout.extraFileTypesByTag;
            if (!extraMap || typeof extraMap !== 'object') return [];
            const recTags = String(ctx.record?.Tags ?? ctx.record?.tags ?? '').toLowerCase();
            if (!recTags) return [];
            const result = new Set();
            for (const [k, v] of Object.entries(extraMap)) {
                if (recTags.includes(String(k).toLowerCase())) {
                    for (const t of (Array.isArray(v) ? v : [v])) result.add(t);
                }
            }
            return [...result];
        };

        const getFileTypeName = (typeId) => {
            const ft = (ctx.fileTypesData || []).find(t => String(t.TypeID) === String(typeId));
            return ft ? ft.Type : 'Document';
        };

        // Hochladen und Ansehen sitzen an EINEM Knopf (.btn-view → „📄 Scores"): der Dialog
        // listet die Dateien und traegt unten ein Ablegefeld — nach dem Ablegen fragt der
        // Uploader den Dateityp ab. Kein zweiter Knopf und kein zweites Modal mehr.
        const canEditFiles = authService.canEditArchive();
        /** Konfiguration fuer den Uploader im Scores-Dialog.
         *  @param {Function} [after] laeuft nach erfolgreichem Upload (Liste neu zeichnen) */
        const uploadConfig = async (after = null) => {
            const singleTypes = layout.singleUploadTypes || [];
            let occupiedSingleTypes = [];
            if (singleTypes.length > 0) {
                const existingFiles = (ctx.data.files || []).filter(f => String(f.WorksID) === String(workId));
                const allFT = ctx.fileTypesData || [];
                occupiedSingleTypes = singleTypes.filter(typeName => {
                    const ftObj = allFT.find(t => t.Type === typeName);
                    return ftObj && existingFiles.some(f => String(f.FileTypes) === String(ftObj.TypeID));
                });
            }
            const baseAllowed = ctx.params?.allowedFileTypes || layout.allowedFileTypes || [];
            const extraFromTags = resolveExtraTypesFromTags();
            await ensureFileTypesExist(extraFromTags);
            const mergedAllowed = [...new Set([...baseAllowed, ...extraFromTags])];
            return {
                workId,
                title: ctx.record.Title,
                fileTypes: ctx.fileTypesData || [],
                allowedTypes: mergedAllowed,
                excludeTypes: occupiedSingleTypes,
                defaultTypeId: ctx.params?.defaultFileTypeId || layout.defaultFileTypeId,
                accentColor,
                onUploadComplete: () => {
                    ctx.data.files = dataService.get('Files') || [];
                    ctx.filesData = ctx.data.files;

                    const badge = modal.querySelector('.btn-view .badge');
                    if (badge) badge.textContent = String(ctx.data.files.filter(f => String(f.WorksID) === String(workId)).length);
                    ctx.refreshReanalyzeBtn?.();
                    after?.();
                }
            };
        };

        // Ein Knopf fuer alles: Dateien ansehen, hinzufuegen, Typ aendern, loeschen.
        const viewBtn = modal.querySelector('.btn-view');
        if (viewBtn) {
            const openDocs = async () => {
                const files = (ctx.data.files || []).filter(f => String(f.WorksID) === String(workId));
                // Besetzungen (Scorings, 13.12.2026): Fassungen des Werks, je Datei als Pille; Verwaltung über „🎼 Scorings"
                const wsMod = await import('/src/core/work-scorings.js');
                const scorings = await wsMod.listScorings(workId);
                // Kein „All“: immer eine Fassung gewählt, beim Öffnen die Standard-Fassung (Original) — User-Wunsch 13.12.2026
                if (scorings.length && !scorings.some(s => s.id === wsMod.uploadTargetFor(workId)))
                    wsMod.setUploadTarget(workId, (scorings.find(s => s.isDefault) || scorings[0]).id);
                // Orchester-/Instrumentalstimmen als Untereinträge direkt unter der Full Score (13.11.2026)
                const isPartFile = (f) => /^(orchestra|instrumental part)$/i.test(getFileTypeName(f.FileTypes) || '');
                const partFiles = files.filter(isPartFile).sort((a, b) => ((a.Instrument === 'All parts') - (b.Instrument === 'All parts'))
                    || String(a.Instrument || '~').localeCompare(String(b.Instrument || '~')));
                const otherFiles = files.filter(f => !isPartFile(f));
                const fsAt = otherFiles.findIndex(f => /^full score$/i.test(getFileTypeName(f.FileTypes) || ''));
                const orderedFiles = fsAt >= 0 ? [...otherFiles.slice(0, fsAt + 1), ...partFiles, ...otherFiles.slice(fsAt + 1)] : [...otherFiles, ...partFiles];
                const sub = document.createElement('div');
                sub.className = `modal ${p}-sub-modal`;
                sub.innerHTML = `
                    <div class="${p}-sub-box${canEditFiles ? ` ${p}-sub-has-drop` : ''}">
                        <div class="${p}-sub-header">
                            <h3>Scores (${files.length})</h3>
                            ${scorings.length ? `<span class="ws-filter" title="Show only the files of one scoring — new uploads then go into that scoring" style="margin-left:auto;margin-right:8px;display:inline-flex;gap:4px;flex-wrap:wrap;">
                                ${scorings.map(s => `<button type="button" data-ws-filter="${s.id}" style="border:1px solid ${wsMod.uploadTargetFor(workId) === s.id ? '#f59e0b;background:#fde68a' : '#e2e8f0;background:#fff'};color:#78350f;border-radius:999px;padding:2px 10px;cursor:pointer;font-size:12px;">${_esc(s.name)}</button>`).join('')}
                            </span>` : ''}
                            ${canEditFiles || scorings.length ? `<button type="button" class="ws-open-btn" title="Instrumentations of this work (e.g. Original and a Christmas version) — which parts belong to which" style="${scorings.length ? '' : 'margin-left:auto;'}margin-right:10px;border:1px solid #fcd34d;background:#fffbeb;color:#92400e;border-radius:8px;padding:4px 10px;cursor:pointer;font-size:13px;">🎼 Scorings${scorings.length ? ` (${scorings.length})` : ''}</button>` : ''}
                            <button class="close-btn" style="background:none;border:none;font-size:20px;cursor:pointer;">\u00D7</button>
                        </div>
                        <div class="${p}-sub-cols">
                        <div class="${p}-sub-body">
                            ${files.length
                        ? orderedFiles.map(f => {
                            const typeName = f.FileTypes ? getFileTypeName(f.FileTypes) : (f.FileType || 'Doc');
                            const lower = (f.FileName || '').toLowerCase();
                            const isPdf = lower.endsWith('.pdf');
                            const isVideo = /\.(mp4|m4v|mov|webm)$/.test(lower);
                            const isAudio = /\.(mp3|m4a|wav|ogg|aac)$/.test(lower) || isVideo;
                            const isPractice = /\.(midi?|musicxml|xml|mxl)$/.test(lower);
                            const fileId = f.FilesID || f.id || '';
                            const downloadUrl = `/src/server/download.php?worksId=${f.WorksID}&file=${encodeURIComponent(f.FileName)}`;
                            const isPart = isPartFile(f);
                            // Stimmen: Instrument steht schon in der Pille (= Name der Zeile) — daneben nur noch der Rest, z. B. „(2)“
                            const hasPill = /^(orchestra|instrumental part)$/i.test(typeName);
                            const label = shortScoreFileLabel(f, typeName, ctx.record?.Title);
                            const linkText = hasPill && f.Instrument && label.startsWith(f.Instrument) ? label.slice(f.Instrument.length).trim() : label;
                            return `<div class="${p}-att-row" data-fileid="${fileId}" data-ws="${scorings.filter(s => s.fileIds.includes(Number(fileId))).map(s => s.id).join(',')}"${isPart ? ' style="margin-left:22px;border-left:2px solid #c7d2fe;padding-left:8px;"' : ''}>
                                ${isPart ? '<span style="color:#94a3b8;margin-right:-4px;">↳</span>' : ''}
                                <span class="type" title="${_esc(typeName)}">${_esc(isPart ? 'Part' : typeName)}</span>
                                <button class="edit-type-btn" data-fileid="${fileId}" data-filename="${_esc(f.FileName)}" data-typeid="${f.FileTypes || ''}" title="Change type">\u270F\uFE0F</button>
                                ${hasPill ? `<button class="instr-btn" data-fileid="${fileId}" title="Instrument of this part — click to change" style="border:1px solid #c7d2fe;background:#eef2ff;color:#3730a3;border-radius:999px;cursor:pointer;${f.Instrument ? 'padding:2px 10px;font-size:14px;font-weight:500;white-space:nowrap;' : 'padding:0 8px;font-size:12px;'}">🎻 ${_esc(f.Instrument || 'Instrument?')}</button>` : ''}
                                <a class="att-link" href="${downloadUrl}" target="_blank" title="${_esc(f.FileName)}">${_esc(linkText)}</a>
                                ${isPdf && canEditFiles && (!isPart || !f.Instrument || f.Instrument === 'All parts') ? `<button class="split-btn" data-fileid="${fileId}" title="Instrument parts: read pages and create part files (e.g. a missing Trombone II)">✂️</button>` : ''}
                                ${isPdf ? `<button class="pdf-view-btn" data-works-id="${f.WorksID}" data-filename="${_esc(f.FileName)}" title="View / rotate / crop">\u{1F441}\uFE0F</button>` : ''}
                                ${isAudio ? `<button class="audio-toggle-btn" data-fileid="${fileId}" title="Play recording">\u25B6\uFE0F</button>` : ''}
                                ${isPractice ? `<button class="practice-open-btn" data-url="${_esc(downloadUrl)}" data-filename="${_esc(f.FileName)}" title="Open practice player">\u{1F3B9}</button>` : ''}
                                ${mayDeleteWorkFiles(f.WorksID) ? `<button class="del-btn" data-file="${_esc(f.FileName)}" data-fileid="${fileId}">\u{1F5D1}\uFE0F</button>` : ''}
                                ${isAudio ? `<div class="audio-player-wrap" data-fileid="${fileId}" style="display:none;flex-basis:100%;margin-top:6px;">
                                    ${isVideo
                                        ? `<video controls preload="metadata" playsinline style="width:100%;max-height:360px;background:#000;border-radius:4px;" src="${downloadUrl}"></video>`
                                        : `<audio controls preload="none" style="width:100%;" src="${downloadUrl}"></audio>`}
                                </div>` : ''}
                            </div>`;
                        }).join('')
                        : '<p style="color:#999;">No documents</p>'
                    }
                        </div>
                        ${canEditFiles ? `<div class="${p}-sub-drop file-uploader-compact" id="docsDrop"></div>` : ''}
                        </div>
                    </div>`;

                document.body.appendChild(sub);
                const { modalManager: mm } = await import('/src/components/modal-manager.js');
                // Das Werk-Modal darunter wird abgedunkelt — sonst strahlt es durch (User-Wunsch).
                let reopening = false;
                mm.open(sub, { closeOnBackdrop: false, closeOnEsc: true, onClose: el => { el.remove(); if (!reopening) wsMod.setUploadTarget(workId, 0); } });
                sub.querySelector('.close-btn').onclick = () => mm.close(sub);
                // Filter je Fassung: nur ihre Dateien + die ohne Fassung (gelten für alle); Uploads gehen dann in diese Fassung
                const applyWsFilter = () => {
                    const t = wsMod.uploadTargetFor(workId);
                    sub.querySelectorAll(`.${p}-att-row[data-ws]`).forEach(r => {
                        const ids = r.dataset.ws ? r.dataset.ws.split(',').map(Number) : [];
                        r.style.display = !t || !ids.length || ids.includes(t) ? '' : 'none';
                    });
                    sub.querySelectorAll('[data-ws-filter]').forEach(b => {
                        const on = Number(b.dataset.wsFilter) === t;
                        b.style.background = on ? '#fde68a' : '#fff'; b.style.borderColor = on ? '#f59e0b' : '#e2e8f0';
                    });
                };
                sub.querySelectorAll('[data-ws-filter]').forEach(b => { b.onclick = () => {
                    const id = Number(b.dataset.wsFilter) || 0;
                    wsMod.setUploadTarget(workId, id);
                    applyWsFilter();
                    if (id && canEditFiles && !scorings.find(s => s.id === id)?.isDefault) notify.info(`Showing "${scorings.find(s => s.id === id)?.name}" — new files go into this scoring`);
                }; });
                applyWsFilter();
                const wsBtn = sub.querySelector('.ws-open-btn');
                if (wsBtn) wsBtn.onclick = () => {
                    let changed = false;
                    wsMod.openScoringsManager({
                        workId, title: ctx.record?.Title || '', files, canEdit: canEditFiles,
                        typeName: (f) => (f.FileTypes ? getFileTypeName(f.FileTypes) : (f.FileType || '')),
                        onChanged: () => { changed = true; },
                        onClosed: () => { if (changed) { reopening = true; mm.close(sub); openDocs(); } },
                    });
                };

                // Neue Dateien: Ablegefeld direkt im Dialog — nach dem Ablegen fragt der
                // Uploader den Typ ab. Danach die Liste mit der neuen Datei neu zeichnen.
                // Nach Löschen / Typ ändern neu aufbauen: belegte Einzeltypen (z. B. Melody) werden
                // beim Aufbau berechnet — sonst fehlt der Typ bis zum Neuladen der Seite.
                const dropHost = sub.querySelector('#docsDrop');
                const mountUploader = async () => {
                    if (!dropHost) return;
                    const { createFileUploader } = await import('/src/components/FileUploader.js');
                    createFileUploader({
                        container: dropHost,
                        ...(await uploadConfig(() => { reopening = true; mm.close(sub); openDocs(); }))
                    });
                };
                if (dropHost) dropHost.id = `docsDrop-${workId}-${Date.now()}`;
                await mountUploader();

                // Nur-Lese-Archiv: Typ ändern / löschen raus — Ansehen + Download bleiben.
                // (Das Sub-Modal hängt an <body>, erbt also keine .archive-readonly-Klasse.)
                if (!authService.canEditArchive()) {
                    sub.querySelectorAll('.edit-type-btn, .del-btn, .split-btn').forEach(b => b.remove());
                    sub.querySelectorAll('.instr-btn').forEach(b => { b.disabled = true; });
                }

                // PDF öffnen → simple Vorschau MIT Drehen/Zuschneiden (ersetzt den Annotator;
                // markiert wird direkt am iPad). Sammelband-Stücke geben ihren Seitenbereich mit.
                const openPdf = async (btn) => {
                    try {
                        const { PdfPreviewSimple } = await import('/src/components/PdfPreviewSimple.js');
                        await new PdfPreviewSimple().showForFile(btn.dataset.worksId, btn.dataset.filename, btn.dataset.filename, {
                            tools: canEditFiles,
                            pageStart: ctx.getField(ctx.record, 'PageStart'),
                            pageEnd: ctx.getField(ctx.record, 'PageEnd'),
                            // Notenspalte des Werk-Dialogs (archive-pdf-preview) neu laden
                            onChanged: () => modal.dispatchEvent(new CustomEvent('archive-score-changed')),
                        });
                    } catch (err) {
                        logger.error('PdfPreviewSimple failed:', err);
                        window.open(`/src/server/download.php?worksId=${btn.dataset.worksId}&file=${encodeURIComponent(btn.dataset.filename)}`, '_blank');
                    }
                };
                sub.querySelectorAll('.pdf-view-btn').forEach(btn => { btn.onclick = () => openPdf(btn); });
                // Klick auf den Dateinamen einer PDF öffnet denselben Viewer wie das Auge
                // (statt Download). Herunterladen geht dort über ↗; andere Dateien bleiben Links.
                sub.querySelectorAll(`.${p}-att-row`).forEach(row => {
                    const eye = row.querySelector('.pdf-view-btn');
                    const link = row.querySelector('.att-link');
                    if (!eye || !link) return;
                    link.addEventListener('click', (e) => {
                        if (e.metaKey || e.ctrlKey || e.shiftKey || e.button === 1) return;  // neuer Tab bleibt möglich
                        e.preventDefault();
                        openPdf(eye);
                    });
                });

                sub.querySelectorAll('.audio-toggle-btn').forEach(btn => {
                    btn.onclick = () => {
                        const wrap = sub.querySelector(`.audio-player-wrap[data-fileid="${btn.dataset.fileid}"]`);
                        if (!wrap) return;
                        const audio = wrap.querySelector('audio,video');
                        const isOpen = wrap.style.display !== 'none';
                        sub.querySelectorAll('.audio-player-wrap').forEach(w => {
                            w.style.display = 'none';
                            const a = w.querySelector('audio,video');
                            if (a) { a.pause(); }
                        });
                        sub.querySelectorAll('.audio-toggle-btn').forEach(b => { b.textContent = '▶️'; });
                        if (!isOpen) {
                            wrap.style.display = 'block';
                            btn.textContent = '⏸️';
                            audio.play().catch(() => {});
                        }
                    };
                });

                sub.querySelectorAll('.practice-open-btn').forEach(btn => {
                    btn.onclick = async () => {
                        const { openPracticePlayer } = await import('/src/components/PracticePlayer.js');
                        openPracticePlayer({ url: btn.dataset.url, fileName: btn.dataset.filename, title: btn.dataset.filename });
                    };
                });

                // Edit FileType handler — inline-Dropdown ersetzt das Type-Badge,
                // bei Save: Disk-Rename + DB-Update via rename_file in einem Call
                const computeRenamedFileName = (oldName, oldType, newType, allTypes) => {
                    if (!oldName || newType === oldType) return oldName;
                    const m = oldName.match(/^(.+?) - (.+)$/);
                    if (m) {
                        const prefix = m[1];
                        const known = allTypes.some(t => String(t).toLowerCase() === prefix.toLowerCase());
                        if (known) return `${newType} - ${m[2]}`;
                    }
                    return `${newType} - ${oldName}`;
                };

                // Orchesterstimmen (13.11.2026): Instrument setzen, Sammel-PDF in Stimmen aufteilen (src/core/orchestra-parts.js)
                sub.addEventListener('click', async (e) => {
                    const ib = e.target.closest('.instr-btn'), sb = e.target.closest('.split-btn');
                    if (!ib && !sb) return;
                    const fid = (ib || sb).dataset.fileid;
                    const file = (ctx.data.files || []).find(f => String(f.FilesID || f.id) === String(fid))
                        || (dataService.get('Files') || []).find(f => String(f.FilesID || f.id) === String(fid));
                    if (!file) return;
                    const m = await import('/src/core/orchestra-parts.js');
                    if (ib && !ib.disabled) m.editInstrument(ib, file, () => { reopening = true; mm.close(sub); openDocs(); });
                    if (sb) m.openSplit(file, () => { reopening = true; mm.close(sub); openDocs(); });
                });
                sub.querySelectorAll('.edit-type-btn').forEach(btn => {
                    btn.onclick = () => {
                        const row = btn.closest(`.${p}-att-row`);
                        const typeSpan = row.querySelector('.type');
                        const link = row.querySelector('.att-link');
                        const oldFile = btn.dataset.filename;
                        const oldTypeId = String(btn.dataset.typeid || '');
                        const oldTypeName = (ctx.fileTypesData || []).find(t => String(t.TypeID) === oldTypeId)?.Type || '';
                        const fileId = btn.dataset.fileid || '';

                        // Editor bauen (inline styles, da Sub-Modal-CSS dynamisch ist)
                        const editor = document.createElement('span');
                        editor.className = 'type-editor';
                        editor.style.cssText = 'display:inline-flex;gap:4px;align-items:center;';

                        const select = document.createElement('select');
                        select.className = 'type-edit-select';
                        select.style.cssText = 'padding:2px 6px;font-size:12px;border:1px solid #ccc;border-radius:4px;';
                        (ctx.fileTypesData || [])
                            .slice()
                            .sort((a, b) => (a.Type || '').localeCompare(b.Type || ''))
                            .forEach(t => {
                                const o = document.createElement('option');
                                o.value = String(t.TypeID);
                                o.textContent = t.Type;
                                if (String(t.TypeID) === oldTypeId) o.selected = true;
                                select.appendChild(o);
                            });

                        const btnStyle = 'padding:2px 8px;cursor:pointer;border:1px solid #ccc;border-radius:4px;background:#fff;font-size:12px;line-height:1;';
                        const saveBtn = document.createElement('button');
                        saveBtn.className = 'type-save-btn';
                        saveBtn.type = 'button';
                        saveBtn.textContent = '✓';
                        saveBtn.title = 'Save';
                        saveBtn.style.cssText = btnStyle + 'color:#16a34a;';

                        const cancelBtn = document.createElement('button');
                        cancelBtn.className = 'type-cancel-btn';
                        cancelBtn.type = 'button';
                        cancelBtn.textContent = '✕';
                        cancelBtn.title = 'Cancel';
                        cancelBtn.style.cssText = btnStyle + 'color:#dc2626;';

                        editor.appendChild(select);
                        editor.appendChild(saveBtn);
                        editor.appendChild(cancelBtn);

                        typeSpan.style.display = 'none';
                        btn.style.display = 'none';
                        typeSpan.insertAdjacentElement('afterend', editor);
                        select.focus();

                        const restore = () => {
                            editor.remove();
                            typeSpan.style.display = '';
                            btn.style.display = '';
                        };

                        cancelBtn.onclick = restore;

                        saveBtn.onclick = async () => {
                            const newTypeId = String(select.value);
                            if (newTypeId === oldTypeId) { restore(); return; }
                            const newTypeObj = (ctx.fileTypesData || []).find(t => String(t.TypeID) === newTypeId);
                            if (!newTypeObj) { restore(); return; }

                            const allTypeNames = (ctx.fileTypesData || []).map(t => t.Type).filter(Boolean);
                            const newFile = computeRenamedFileName(oldFile, oldTypeName, newTypeObj.Type, allTypeNames);

                            saveBtn.disabled = true;
                            saveBtn.textContent = '…'; // …

                            try {
                                const resp = await fetch('/src/server/file_handler.php?action=rename_file', {
                                    method: 'POST',
                                    headers: { 'Content-Type': 'application/json' },
                                    body: JSON.stringify({
                                        WorksID: workId,
                                        oldFileName: oldFile,
                                        newFileName: newFile,
                                        FilesID: fileId || null,
                                        FileTypesID: parseInt(newTypeId, 10)
                                    })
                                });
                                const data = await resp.json();
                                if (!resp.ok || data.status !== 'success') {
                                    throw new Error(data.message || `HTTP ${resp.status}`);
                                }
                                const finalName = data.FileName || newFile;

                                // DOM-Updates
                                typeSpan.textContent = newTypeObj.Type;
                                if (link) {
                                    link.textContent = finalName;
                                    link.href = `/src/server/download.php?worksId=${workId}&file=${encodeURIComponent(finalName)}`;
                                }
                                btn.dataset.filename = finalName;
                                btn.dataset.typeid = newTypeId;
                                row.querySelectorAll('[data-filename]').forEach(el => { el.dataset.filename = finalName; });
                                row.querySelectorAll('[data-file]').forEach(el => { el.dataset.file = finalName; });

                                // Lokalen Cache pflegen (dataService + ctx.data.files)
                                const matches = (f) =>
                                    (fileId && String(f.FilesID || f.id) === String(fileId)) ||
                                    (String(f.WorksID) === String(workId) && f.FileName === oldFile);
                                const apply = (f) => {
                                    f.FileName = finalName;
                                    f.FilePath = finalName;
                                    f.FileTypes = parseInt(newTypeId, 10);
                                };
                                try {
                                    const cache = dataService.get('Files') || [];
                                    cache.forEach(f => { if (matches(f)) apply(f); });
                                    dataService.setLocalData('Files', cache);
                                } catch {}
                                (ctx.data.files || []).forEach(f => { if (matches(f)) apply(f); });

                                window.dispatchEvent(new CustomEvent('filesData-updated'));
                                restore();
                                mountUploader();
                                notify.success('File type updated');
                            } catch (err) {
                                logger.error('[archive-documents] Rename failed:', err);
                                notify.error('Could not rename file');
                                saveBtn.disabled = false;
                                saveBtn.textContent = '✓';
                            }
                        };
                    };
                });

                // Delete file handler
                sub.querySelectorAll('.del-btn').forEach(btn => {
                    btn.onclick = async () => {
                        const { confirm } = await import('/src/core/confirmDialog.js');
                        if (!await confirm({ message: `Delete file "${btn.dataset.file}"?`, danger: true })) return;
                        try {
                            const storageRes = await fetch('/src/server/file_handler.php?action=delete_file', {
                                method: 'POST',
                                headers: { 'Content-Type': 'application/json' },
                                body: JSON.stringify({ WorksID: workId, FileName: btn.dataset.file })
                            });
                            await storageRes.json();
                            if (btn.dataset.fileid) {
                                await fetch(`/api/db-proxy.php?table=Files&id=${btn.dataset.fileid}`, { method: 'DELETE' });
                            }
                            try {
                                const filesCache = dataService.get('Files') || [];
                                const upd = filesCache.filter(f => {
                                    if (btn.dataset.fileid && String(f.FilesID || f.id) === String(btn.dataset.fileid)) return false;
                                    if (String(f.WorksID) === String(workId) && f.FileName === btn.dataset.file) return false;
                                    return true;
                                });
                                dataService.setLocalData('Files', upd);
                            } catch (e) { }
                            ctx.data.files = (ctx.data.files || []).filter(f => {
                                if (btn.dataset.fileid && String(f.FilesID || f.id) === String(btn.dataset.fileid)) return false;
                                if (String(f.WorksID) === String(workId) && f.FileName === btn.dataset.file) return false;
                                return true;
                            });
                            btn.closest(`.${p}-att-row`).remove();
                            const badge2 = modal.querySelector('.btn-view .badge');
                            if (badge2) badge2.textContent = Math.max(0, parseInt(badge2.textContent) - 1);
                            sub.querySelector('h3').textContent = `Scores (${sub.querySelectorAll(`.${p}-att-row`).length})`;
                            // Leere Liste: Dialog offen lassen — von hier aus laedt man direkt neu hoch.
                            const body = sub.querySelector(`.${p}-sub-body`);
                            if (body && sub.querySelectorAll(`.${p}-att-row`).length === 0) {
                                body.innerHTML = '<p style="color:#999;">No documents</p>';
                                sub.querySelector('h3').textContent = 'Scores (0)';
                            }
                            mountUploader();
                            window.dispatchEvent(new CustomEvent('filesData-updated'));
                        } catch (error) {
                            logger.error(`[${layout.badge}Detail] Delete file error:`, error);
                            notify.error('Failed to delete file');
                        }
                    };
                });
            };
            viewBtn.onclick = openDocs;
        }
    }
};

// 14b. ARCHIVE: LITURGICAL YEAR — entfernt. Saison/Fest + Wedding/Funeral laufen jetzt
// über "Assigned Sundays" (archive-liturgical-occasions / WorkLiturgicalOccasion).

// ============================================================
// 14b. ARCHIVE: LITURGICAL YEAR — ASSIGNED SUNDAYS
// Zugeordnete Sonntage/Feste (WorkLiturgicalOccasion) anzeigen, per KI vorschlagen, von Hand
// bearbeiten — über das gemeinsame Panel aus src/core/archive-completion/occasion-panel.js.
// Steuerbar über das Layout-JSON (Behavior in choir/hymn/psalm/alleluia).
// Platziert sich in die rechte Spalte, falls vorhanden direkt unter dem "Liturgical Year"-Feld.
// ============================================================
behaviorRegistry['archive-liturgical-occasions'] = {
    label: 'Assigned Sundays',
    description: 'Liturgical-year Sundays/feasts this piece is assigned to (AI suggestions + manual edit)',
    hasButton: false,
    async init(ctx) {
        if (!ctx.isArchive) return;
        const p = ctx.prefix;
        const modal = ctx.dlg;
        const right = modal.querySelector(`.${p}-right`);
        if (!right) return;
        if (modal.querySelector(`.${p}-occ-panel`)) return;   // doppelte Init vermeiden

        const { occasionPanelHtml, mountOccasionPanel } = await import('/src/core/archive-completion/occasion-panel.js');
        const canEdit = authService.canEditArchive();
        const sec = document.createElement('div');
        sec.className = `${p}-occ-panel`;
        sec.innerHTML = occasionPanelHtml({ title: '🗓️ Liturgical Year — Assigned Sundays', editable: canEdit });
        // Nur-Lese-Archiv: KI-Vorschläge übernehmen würde schreiben → Knopf raus.
        if (!canEdit) sec.querySelector('[data-occ="analyze"]')?.remove();

        // Unter das "Liturgical Year"-Feld einsortieren; sonst links ans Ende (dort ist Platz,
        // die rechte Spalte trägt Links und Aufnahmen); ohne linke Spalte VOR die rechten
        // Extra-Felder (z.B. Melody Preview soll UNTER der Sektion stehen); sonst ans Ende.
        const lyField = right.querySelector('#dm-lityear')?.closest(`.${p}-field`);
        const left = modal.querySelector(`.${p}-layout:not(.is-album) > .${p}-left`);
        const rightExtra = right.querySelector(`.${p}-right-extra`);
        if (lyField) lyField.after(sec);
        else if (left) left.appendChild(sec);
        else if (rightExtra) right.insertBefore(sec, rightExtra);
        else right.appendChild(sec);

        mountOccasionPanel(sec.firstElementChild, { workId: ctx.workId });
    }
};

// ============================================================
// 15. ARCHIVE: LINKS
// ============================================================

/** YouTube-Link → im Player oben abspielen, sonst in neuem Tab öffnen. */
function _wireExternalLink(modal, p, a) {
    a.onclick = (e) => {
        e.preventDefault();
        const ytid = a.dataset.ytid;
        if (!ytid) { window.open(a.dataset.url, '_blank'); return; }
        let player = modal.querySelector('#dm-player');
        if (!player) {
            const linksBox = modal.querySelector(`.${p}-links`);
            if (!linksBox) return;
            player = document.createElement('div');
            player.className = `${p}-links-player`;
            player.id = 'dm-player';
            linksBox.insertBefore(player, linksBox.firstChild);
        }
        player.innerHTML = `<iframe src="https://www.youtube-nocookie.com/embed/${encodeURIComponent(ytid)}?rel=0" allowfullscreen></iframe>`;
        player.style.display = 'block';
        modal.querySelectorAll(`.${p}-links-list a`).forEach(x => x.classList.remove('active-link'));
        a.classList.add('active-link');
    };
}

/** ✕ an einer Link-Zeile (nur im Bearbeiten-Modus sichtbar). */
function _wireLinkDelete(modal, p, btn) {
    btn.onclick = async () => {
        const id = btn.dataset.linkid;
        if (!id) return;
        const { confirm } = await import('/src/core/confirmDialog.js');
        if (!await confirm({ message: 'Delete this link?', danger: true })) return;
        try {
            // db-proxy-Write → der fetch-interceptor nimmt den Link selbst aus dem Cache
            const res = await fetch(`/api/db-proxy.php?table=ExternalLinks&id=${encodeURIComponent(id)}`, { method: 'DELETE' });
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            btn.closest(`.${p}-link-row`)?.remove();
            modal.dispatchEvent(new CustomEvent('archive-links-changed', { bubbles: false }));
        } catch (e) {
            logger.error('[archive-links] delete failed:', e);
            notify.error('Failed to delete link');
        }
    };
}

function _ensureLinkRowCss(p) {
    if (document.getElementById(`practice-links-css-${p}`)) return;
    const st = document.createElement('style');
    st.id = `practice-links-css-${p}`;
    st.textContent =
        `.${p}-link-row{display:flex;align-items:center;gap:6px;}` +
        `.${p}-link-row>a{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}` +
        `.${p}-link-del{background:transparent;border:none;color:#c0392b;cursor:pointer;font-size:13px;padding:2px 6px;border-radius:4px;flex-shrink:0;}` +
        `.${p}-link-del:hover{background:#c0392b22;}`;
    document.head.appendChild(st);
}

/**
 * External Link am Werk speichern und im offenen Archiv-Dialog anzeigen.
 * Genutzt von „+ Add Link" (unten) und von den YouTube-Vorschlägen (ModalArchiveCompletion.js).
 * @returns {Promise<boolean>}
 */
export async function addArchiveLink({ modal, prefix: p, workId, url }) {
    url = String(url || '').trim();
    if (!url) return false;
    let id = null;
    try {
        const response = await fetch(`/api/db-proxy.php?table=ExternalLinks`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ fields: { WorksID: workId, Url: url } })
        });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        // Cache pflegt der fetch-interceptor (db-proxy-Write) — hier nichts pushen.
        const result = await response.json().catch(() => ({}));
        id = result.data?.[0]?.id ?? result.data?.id ?? result.id ?? null;
    } catch (error) {
        logger.error('[archive-links] add failed:', error);
        notify.error('Failed to add link');
        return false;
    }

    const linksContainer = modal?.querySelector(`.${p}-links`);
    if (linksContainer) {
        _ensureLinkRowCss(p);
        linksContainer.querySelector('.empty-dash')?.remove();
        linksContainer.classList.add('has-links');
        let list = linksContainer.querySelector(`.${p}-links-list`);
        if (!list) {
            list = document.createElement('div');
            list.className = `${p}-links-list`;
            linksContainer.insertBefore(list, linksContainer.querySelector(`.${p}-add-link`));
        }
        const { ytId: getYtId } = await import('/src/core/archive-helpers.js');
        const videoId = getYtId(url);
        let linkHost = 'Link';
        try { linkHost = new URL(url).host.replace('www.', ''); } catch { }

        const row = document.createElement('div');
        row.className = `${p}-link-row`;
        const a = document.createElement('a');
        a.href = url;
        a.dataset.url = url;
        a.dataset.ytid = videoId || '';
        a.textContent = `${videoId ? '▶' : '↗'} ${linkHost}`;
        _wireExternalLink(modal, p, a);
        row.appendChild(a);
        if (id != null) {
            const del = document.createElement('button');
            del.type = 'button';
            del.className = `${p}-link-del edit-only`;
            del.title = 'Delete link';
            del.textContent = '✕';
            del.dataset.linkid = id;
            _wireLinkDelete(modal, p, del);
            row.appendChild(del);
        }
        list.appendChild(row);
        if (videoId) a.click();   // neues Video gleich im Player zeigen
    }
    modal?.dispatchEvent(new CustomEvent('archive-links-changed', { bubbles: false }));
    return true;
}

behaviorRegistry['archive-links'] = {
    label: 'Links',
    description: 'External links and YouTube embeds for archive',
    hasButton: false,
    init(ctx) {
        if (!ctx.isArchive) return;
        const p = ctx.prefix;
        const modal = ctx.dlg;
        const workId = ctx.workId;

        // Link click handlers
        modal.querySelectorAll(`.${p}-links-list a:not(.${p}-practice-link)`).forEach(link => _wireExternalLink(modal, p, link));

        // Rehearsal tracks: Stimm-Knopf lädt den gemeinsamen Player, erneuter Klick pausiert/spielt.
        modal.querySelectorAll(`.${p}-tracks`).forEach(box => {
            const wrap = box.querySelector(`.${p}-track-player`);
            const audio = wrap?.querySelector('audio');
            const dl = wrap?.querySelector('a');
            if (!audio) return;
            const chips = [...box.querySelectorAll(`.${p}-track-chip`)];
            const mark = () => chips.forEach(c => c.classList.toggle('playing', c.dataset.src === audio.dataset.src && !audio.paused));
            audio.addEventListener('play', mark);
            audio.addEventListener('pause', mark);
            audio.addEventListener('ended', mark);
            chips.forEach(chip => chip.addEventListener('click', () => {
                if (audio.dataset.src === chip.dataset.src) { audio.paused ? audio.play().catch(() => {}) : audio.pause(); return; }
                audio.dataset.src = chip.dataset.src;
                audio.src = chip.dataset.src;
                dl.href = chip.dataset.src + '&download=1';
                dl.setAttribute('download', chip.dataset.name || '');
                wrap.hidden = false;
                audio.play().catch(() => {});
            }));
        });

        // --- Practice tracks in the table + per-link delete (edit mode) ---
        const linksBox = modal.querySelector(`.${p}-links`);
        if (linksBox) {
            _ensureLinkRowCss(p);

            const practice = (ctx.data?.files || dataService.get('Files') || []).filter(f =>
                String(f.WorksID) === String(workId) && /\.(midi?|musicxml|xml|mxl)$/i.test(String(f.FileName || '')));

            let list = modal.querySelector(`.${p}-links-list`);
            if (!list && practice.length) {
                const dash = linksBox.querySelector('.empty-dash');
                if (dash) dash.remove();
                linksBox.classList.add('has-links');
                list = document.createElement('div');
                list.className = `${p}-links-list`;
                linksBox.insertBefore(list, modal.querySelector(`.${p}-add-link`));
            }

            if (list) {
                // Wrap existing external links and add a delete button (URL -> id).
                const idByUrl = {};
                (dataService.get('ExternalLinks') || [])
                    .filter(l => String(l.WorksID) === String(workId))
                    .forEach(l => { idByUrl[l.Url] = l.ExternalLinksID ?? l.id; });
                list.querySelectorAll(`a:not(.${p}-practice-link)`).forEach(a => {
                    if (a.closest(`.${p}-link-row`)) return;
                    const row = document.createElement('div');
                    row.className = `${p}-link-row`;
                    a.parentNode.insertBefore(row, a);
                    row.appendChild(a);
                    const id = idByUrl[a.dataset.url];
                    if (id != null) {
                        const del = document.createElement('button');
                        del.type = 'button';
                        del.className = `${p}-link-del edit-only`;
                        del.title = 'Delete link';
                        del.textContent = '✕';
                        del.dataset.linkid = id;
                        _wireLinkDelete(modal, p, del);
                        row.appendChild(del);
                    }
                });

                // Append practice-track rows.
                practice.forEach((f, i) => {
                    const url = `/src/server/download.php?worksId=${workId}&file=${encodeURIComponent(f.FileName)}`;
                    const row = document.createElement('div');
                    row.className = `${p}-link-row`;
                    const a = document.createElement('a');
                    a.href = '#';
                    a.className = `${p}-practice-link`;
                    a.dataset.url = url;
                    a.dataset.filename = f.FileName;
                    a.textContent = practice.length > 1 ? `\u{1F3B9} Practice Tracks ${i + 1}` : '\u{1F3B9} Practice Tracks';
                    row.appendChild(a);
                    list.appendChild(row);
                });
            }

            modal.querySelectorAll(`.${p}-practice-link`).forEach(link => {
                link.onclick = async (e) => {
                    e.preventDefault();
                    const { openPracticePlayer } = await import('/src/components/PracticePlayer.js');
                    openPracticePlayer({ url: link.dataset.url, fileName: link.dataset.filename, title: link.dataset.filename });
                };
            });
        }

        // Add link button
        const addBtn = modal.querySelector(`.${p}-add-link`);
        if (addBtn) {
            addBtn.onclick = async () => {
                const url = prompt('Enter URL:');
                if (!url) return;
                await addArchiveLink({ modal, prefix: p, workId, url });
            };
        }
    }
};

// ============================================================
// ARCHIVE: PREFERRED
// ============================================================
behaviorRegistry['archive-preferred'] = {
    label: 'Preferred',
    description: 'Preferred checkbox in the right sidebar',
    hasButton: false,
    init(ctx) {
        // Rendered inline by showArchiveDetail; no extra init needed.
    }
};

// ============================================================
// ARCHIVE: ARCHIVED (Yes/No + Freitext-Ort)
// ============================================================
behaviorRegistry['archive-archived'] = {
    label: 'Archive',
    description: 'Yes/No "Archive" toggle in the right sidebar; when Yes, a free-text location field appears',
    hasButton: false,
    init(ctx) {
        // Rendered inline by showArchiveDetail. Toggle location field visibility.
        const modal = ctx.dlg;
        if (!modal) return;
        const cb = modal.querySelector('#dm-archived');
        const locField = modal.querySelector('#dm-archive-location-field');
        if (!cb || !locField) return;
        const sync = () => locField.classList.toggle('hidden', !cb.checked);
        cb.addEventListener('change', sync);
        sync();
    }
};

// ============================================================
// 17. ARCHIVE: VERSES (Quill Editor)
// ============================================================
behaviorRegistry['archive-verses'] = {
    label: 'Verses',
    description: 'Quill rich-text editor for psalm verses',
    hasButton: false,
    async init(ctx) {
        if (!ctx.isArchive) return;
        const p = ctx.prefix;
        const modal = ctx.dlg;
        const versesContainer = modal.querySelector(`.${p}-verses-field`);
        if (!versesContainer) return;

        try {
            const { loadQuill, registerQuillFonts, setupVerseFormatting } = await import('/src/core/archive-helpers.js');
            await loadQuill();
            registerQuillFonts();
            const editorEl = versesContainer.querySelector('#dm-verses-editor');
            if (editorEl) {
                const quillVerses = new Quill(editorEl, {
                    theme: 'snow',
                    placeholder: 'Enter psalm verses...',
                    modules: {
                        toolbar: [
                            [{ font: ['AdobeCaslon', 'Liturgy', 'serif', 'sans-serif', 'monospace'] }],
                            ['bold', 'italic'],
                            [{ color: [] }]
                        ]
                    }
                });
                quillVerses.root.innerHTML = ctx.record.Verses || '';
                setupVerseFormatting(quillVerses);
                ctx.setQuillVerses(quillVerses);
                // Apply initial edit state
                quillVerses.enable(modal.classList.contains('edit-mode'));
            }
        } catch (e) {
            logger.warn('Failed to load Quill for Verses:', e);
        }
    }
};

// ============================================================
// Geteilte PDF-Bild-Vorschau (score-thumb.php) mit Hover-Lupe.
// Genutzt vom Verses-Extract (Psalm) und vom archive-pdf-preview-Behavior (Alleluia).
// ============================================================
function injectPdfPreviewCss() {
    if (document.getElementById('apdf-preview-style')) return;
    const st = document.createElement('style');
    st.id = 'apdf-preview-style';
    st.textContent = `
        .apdf-preview { margin-top:10px; border:1px solid #e5e7eb; border-radius:8px; background:#fff; }
        .apdf-prev-h { display:flex; align-items:center; gap:6px; padding:6px 10px; font-size:12px; font-weight:600; color:#475569; border-bottom:1px solid #f1f5f9; }
        .apdf-prev-close { margin-left:auto; background:none; border:none; font-size:16px; line-height:1; cursor:pointer; color:#94a3b8; }
        .apdf-prev-nav { display:flex; align-items:center; justify-content:center; gap:10px; padding:6px 8px; border-bottom:1px solid #f1f5f9; }
        .apdf-prev-nav button { width:32px; height:26px; border:1px solid #e2e8f0; border-radius:5px; background:#fff; cursor:pointer; font-size:17px; line-height:1; }
        .apdf-prev-nav button:hover:not(:disabled) { background:#f1f5f9; }
        .apdf-prev-nav button:disabled { opacity:.35; cursor:default; }
        .apdf-prev-pos { font-size:12px; color:#475569; min-width:88px; text-align:center; }
        .apdf-prev-hint { padding:4px 10px; font-size:11.5px; color:#64748b; border-bottom:1px solid #f1f5f9; }
        .apdf-prev-marked { color:#b91c1c; font-weight:600; }
        .apdf-prev-pgwrap.is-marked::after { content:'🗑 will be deleted'; position:absolute; inset:0; display:flex; align-items:center; justify-content:center;
            background:rgba(220,38,38,.35); border:2px solid #dc2626; border-radius:4px; color:#fff; font-weight:700; font-size:13px; text-shadow:0 1px 3px rgba(0,0,0,.6); pointer-events:none; }
        .apdf-prev-tools { margin-left:auto; display:inline-flex; gap:4px; }
        .apdf-prev-tools button { background:#fff; border:1px solid #e2e8f0; border-radius:5px; padding:2px 7px; font-size:13px; line-height:1.3; cursor:pointer; }
        .apdf-prev-tools button:hover { background:#f1f5f9; }
        .apdf-prev-tools button:disabled { opacity:.5; cursor:wait; }
        .apdf-prev-close:hover { color:#475569; }
        .apdf-prev-pages { padding:8px; display:flex; flex-direction:column; gap:8px; }
        .apdf-prev-pgwrap { position:relative; overflow:hidden; cursor:zoom-in; }
        .apdf-prev-img { width:100%; display:block; border:1px solid #eee; border-radius:4px; background:#fafafa; }
        .apdf-prev-lens { position:absolute; width:240px; height:150px; border:2px solid var(--brand-gold); border-radius:8px; background-repeat:no-repeat; background-color:#fff; pointer-events:none; box-shadow:0 4px 14px rgba(0,0,0,.25); z-index:5; }
        .apdf-prev-lens[hidden] { display:none; }
        /* Bearbeiten-Modus: keine Lupe (dort wird per Doppelklick markiert, nicht gelesen) */
        .edit-mode .apdf-prev-lens { display:none !important; }
        .edit-mode .apdf-prev-pgwrap { cursor:pointer; }
    `;
    document.head.appendChild(st);
}

/**
 * Baut die Vorschau-Box (Seiten-Bilder + Hover-Lupe) für eine Werk-PDF.
 * @param {string|number} worksId
 * @param {string} fname      Dateiname (Basename) der PDF
 * @param {string} label      Kopfzeile, z. B. "Cantor PDF · datei.pdf"
 * @param {string} extraClass zusätzliche Klasse fürs gezielte Entfernen
 * @param {object} [opts]     { maxPages = 4, closable = true, bust = '', from = 1, to = 0, single = false, start = 0 }
 *                            bust haengt ein &v= an (nach einer Aenderung keine alten Bilder); from/to =
 *                            Seitenbereich eines Sammelband-Stuecks (0 = bis zum Ende). single: EINE Seite
 *                            mit ‹ › (box.step/goTo/current) statt Scroll-Liste — laedt nur die gezeigte Seite
 *                            und die naechste vorab; start = Seite, auf der sie aufgehen soll.
 */
export function buildPdfPreviewBox(worksId, fname, label, extraClass = '', { maxPages = 4, closable = true, bust = '', from = 1, to = 0, single = false, start = 0 } = {}) {
    injectPdfPreviewCss();
    const base = `/api/score-thumb.php?worksId=${encodeURIComponent(worksId)}&file=${encodeURIComponent(fname)}${bust ? `&v=${encodeURIComponent(bust)}` : ''}`;
    const box = document.createElement('div');
    box.className = 'apdf-preview' + (extraClass ? ` ${extraClass}` : '');
    box.innerHTML = `
        <div class="apdf-prev-h">\u{1F4C4} ${escapeHtml(label)}
            ${closable ? '<button type="button" class="apdf-prev-close" title="Close preview">&times;</button>' : ''}
        </div>
        <div class="apdf-prev-pages"></div>`;
    const closeBtn = box.querySelector('.apdf-prev-close');
    if (closeBtn) closeBtn.onclick = () => box.remove();

    const pagesEl = box.querySelector('.apdf-prev-pages');
    const ZOOM = 2.4;
    const makePage = (pg) => {
        const wrap = document.createElement('div');
        wrap.className = 'apdf-prev-pgwrap';
        wrap.dataset.page = String(pg);
        const img = document.createElement('img');
        img.className = 'apdf-prev-img';
        img.loading = 'lazy';
        img.alt = `Page ${pg}`;
        img.src = `${base}&page=${pg}`;
        const lens = document.createElement('div');
        lens.className = 'apdf-prev-lens';
        lens.hidden = true;
        wrap.append(img, lens);
        // Hover-Lupe: vergrößerter Ausschnitt folgt der Maus
        wrap.addEventListener('mousemove', (e) => {
            const r = img.getBoundingClientRect();
            if (!r.width) return;
            lens.hidden = false;
            lens.style.backgroundImage = `url("${img.src}")`;
            lens.style.backgroundSize = `${r.width * ZOOM}px ${r.height * ZOOM}px`;
            const x = e.clientX - r.left, y = e.clientY - r.top;
            const lw = lens.offsetWidth, lh = lens.offsetHeight;
            lens.style.left = `${x - lw / 2}px`;
            lens.style.top = `${y - lh / 2}px`;
            lens.style.backgroundPosition = `${-(x * ZOOM - lw / 2)}px ${-(y * ZOOM - lh / 2)}px`;
        });
        wrap.addEventListener('mouseleave', () => { lens.hidden = true; });
        return wrap;
    };
    const addPage = (pg) => pagesEl.appendChild(makePage(pg));
    const first = Math.max(1, parseInt(from, 10) || 1);

    if (single) {
        let last = Math.max(first, parseInt(start, 10) || first);   // bis die Seitenzahl da ist
        let cur = last;
        let known = false;
        const nav = document.createElement('div');
        nav.className = 'apdf-prev-nav';
        nav.innerHTML = `
            <button type="button" data-nav="-1" title="Previous page (←)">‹</button>
            <span class="apdf-prev-pos"></span>
            <button type="button" data-nav="1" title="Next page (→)">›</button>`;
        pagesEl.before(nav);
        const wrap = makePage(cur);
        const img = wrap.querySelector('img');
        img.loading = 'eager';
        pagesEl.appendChild(wrap);
        const render = () => {
            wrap.dataset.page = String(cur);
            const src = `${base}&page=${cur}`;
            if (img.getAttribute('src') !== src) img.src = src;
            img.alt = `Page ${cur}`;
            nav.querySelector('.apdf-prev-pos').textContent =
                `Page ${cur - first + 1} / ${known ? last - first + 1 : '…'}`;
            nav.querySelector('[data-nav="-1"]').disabled = cur <= first;
            nav.querySelector('[data-nav="1"]').disabled = known && cur >= last;
            if (known && cur < last) new Image().src = `${base}&page=${cur + 1}`;   // naechste Seite vorladen
            box.dispatchEvent(new CustomEvent('apdf-page', { detail: { page: cur } }));
        };
        box.current = () => cur;
        box.goTo = (n) => {
            const t = Math.max(first, known ? Math.min(last, n) : n);
            if (t !== cur) { cur = t; render(); }
        };
        box.step = (d) => box.goTo(cur + d);
        nav.addEventListener('click', (e) => {
            const b = e.target.closest('[data-nav]');
            if (b) box.step(Number(b.dataset.nav));
        });
        // Mausrad / Trackpad ueber der Seite blaettert, statt den Dialog zu scrollen. Trackpads liefern
        // viele kleine Schritte mit Nachlauf: Weg aufsummieren, je Blaettern kurz sperren.
        let wheelAcc = 0, wheelLock = 0;
        pagesEl.addEventListener('wheel', (e) => {
            e.preventDefault();
            const now = Date.now();
            if (now < wheelLock) return;
            wheelAcc += e.deltaY;
            if (Math.abs(wheelAcc) < 40) return;
            const d = wheelAcc > 0 ? 1 : -1;
            wheelAcc = 0; wheelLock = now + 350;
            box.step(d);
        }, { passive: false });
        render();
        fetch(`${base}&count=1`, { credentials: 'same-origin' })
            .then(r => r.ok ? r.json() : { pages: 0 })
            .then(d => {
                const total = parseInt(d.pages, 10) || 0;
                if (!total) return;
                box.dataset.pages = String(total);
                last = Math.max(first, Math.min(total, parseInt(to, 10) > 0 ? parseInt(to, 10) : total));
                known = true;
                cur = Math.min(cur, last);
                render();
            })
            .catch(() => { /* ohne Seitenzahl: blaettern bleibt nach vorn offen */ });
        return box;
    }

    addPage(first);
    fetch(`${base}&count=1`, { credentials: 'same-origin' })
        .then(r => r.ok ? r.json() : { pages: first })
        .then(d => {
            const total = parseInt(d.pages, 10) || first;
            box.dataset.pages = String(total);
            const last = Math.min(total, parseInt(to, 10) > 0 ? parseInt(to, 10) : total, first + maxPages - 1);
            for (let pg = first + 1; pg <= last; pg++) addPage(pg);
        })
        .catch(() => { /* erste Seite reicht */ });
    return box;
}

// ============================================================
// 17b. ARCHIVE: VERSES EXTRACT (AI) — Psalm-Modal
// Button neben dem Verses-Editor → Dialog mit Roh-Text-Eingabe →
// POST /api/psalm-verses-extract.php (Claude fast model + deterministisches
// Server-Postprocessing) → Ergebnis-Blöcke füllen den Quill-Editor als Absätze.
// ============================================================
behaviorRegistry['archive-verses-extract'] = {
    label: 'Extract verses from Cantor PDF (AI)',
    description: 'Analyze the attached Cantor PDF and extract the formatted psalm verse blocks',
    hasButton: false,
    init(ctx) {
        if (!ctx.isArchive) return;
        const p = ctx.prefix;
        const modal = ctx.dlg;
        const versesField = modal.querySelector(`.${p}-verses-field`);
        if (!versesField || versesField.querySelector('.averse-extract-btn')) return;

        // Verses-Feld leer? (aus dem gespeicherten Record). Bei leerem Feld ist der Button
        // AUCH im View-Modus sichtbar; bei vorhandenen Versen nur im Edit-Modus (edit-only).
        const versesHtml = (typeof ctx.getField === 'function' ? (ctx.getField(ctx.record, 'Verses') || '') : (ctx.record?.Verses || ''));
        const versesEmpty = versesHtml.replace(/<[^>]*>/g, '').replace(/[℟.\/\s]/g, '').trim() === '';

        // Quelle wählbar (Cantor- oder Melodie-PDF — die Melodie hat manchmal den saubereren
        // Text). Sichtbar wie der Extract-Button: bei leerem Verses-Feld auch im View-Modus.
        const row = document.createElement('div');
        row.className = 'averse-extract-row' + (versesEmpty ? '' : ' edit-only');
        row.innerHTML = `
            <button type="button" class="averse-extract-btn">\u{1FA84} Extract verses from</button>
            <select class="averse-src" title="Which attached PDF to extract from">
                <option value="cantor">Cantor PDF</option>
                <option value="melody">Melody PDF</option>
            </select>`;
        versesField.insertBefore(row, versesField.firstChild);
        const btn = row.querySelector('.averse-extract-btn');
        const srcSel = row.querySelector('.averse-src');

        // Angehängte Quell-Datei (Cantor=3 / Melodie=7) der aktuell gewählten Quelle
        const srcFile = () => {
            const typeId = srcSel.value === 'melody' ? 7 : 3;
            return (ctx.data?.files || dataService.get('Files') || []).find(f =>
                String(f.WorksID) === String(ctx.workId) && Number(f.FileTypes) === typeId) || null;
        };

        // ── Inline-Vorschau der Quell-PDF (mit Hover-Lupe) unter „Liturgical Year —
        //    Assigned Sundays". Erscheint beim Extract (nur Edit-Modus), verschwindet
        //    beim Wechsel zurück in die View-Ansicht. ──
        const removeSrcPreview = () => modal.querySelector('.averse-src-preview')?.remove();
        const showSrcPreview = () => {
            removeSrcPreview();
            if (!modal.classList.contains('edit-mode')) return;
            const f = srcFile();
            if (!f) return;
            const fname = String(f.FilePath || f.FileName || '').split('/').pop();
            const label = `${srcSel.value === 'melody' ? 'Melody PDF' : 'Cantor PDF'} · ${fname}`;
            const box = buildPdfPreviewBox(ctx.workId, fname, label, 'averse-src-preview');
            const anchor = modal.querySelector(`.${p}-occasions`);
            if (anchor) anchor.after(box);
            else (modal.querySelector(`.${p}-right`) || versesField).appendChild(box);
        };
        // Zurück in die View-Ansicht → Vorschau entfernen
        new MutationObserver(() => {
            if (!modal.classList.contains('edit-mode')) removeSrcPreview();
        }).observe(modal, { attributes: true, attributeFilter: ['class'] });

        // Rechtschreib-Warnungen erscheinen direkt unter der Button-Zeile
        const warnBox = document.createElement('div');
        warnBox.className = 'averse-spell-box';
        warnBox.hidden = true;
        row.insertAdjacentElement('afterend', warnBox);

        if (!document.getElementById('averse-extract-style')) {
            const st = document.createElement('style');
            st.id = 'averse-extract-style';
            st.textContent = `
                .averse-extract-row { display:flex; align-items:center; gap:6px; margin-bottom:6px; }
                .averse-extract-btn { padding:6px 12px; border:1px dashed #059669; background:#ecfdf5; color:#047857; border-radius:6px; font-size:12px; cursor:pointer; }
                .averse-extract-btn:hover { background:#d1fae5; }
                .averse-extract-btn:disabled { opacity:.6; cursor:wait; }
                .averse-src { padding:3px 4px; border:1px solid #a7f3d0; background:#fff; color:#047857; border-radius:6px; font-size:11px; cursor:pointer; }
                .averse-spell-box { margin:0 0 8px; padding:8px 10px; border:1px solid #fcd34d; background:#fffbeb; border-radius:6px; font-size:12px; }
                .averse-spell-title { font-weight:600; color:#b45309; margin-bottom:4px; }
                .averse-spell-item { display:inline-block; margin:2px 6px 2px 0; padding:2px 8px; border:1px solid #fcd34d; background:#fff; border-radius:12px; font-size:12px; cursor:pointer; }
                .averse-spell-item:hover { background:#fef3c7; }
                .averse-spell-item .sw-wrong { color:#b91c1c; text-decoration:line-through; }
                .averse-spell-item .sw-sugg { color:#047857; font-weight:600; }
                .averse-spell-hint { color:#92400e; margin-top:4px; font-size:11px; }
            `;
            document.head.appendChild(st);
        }

        // Extrahierte Verse sofort sichern — unabhaengig von „Save" (der Stift speichert seit
        // 28.10.2026 zwar auch, aber „Cancel" verwirft weiterhin). Geschrieben
        // wird nur das Vers-Feld: andere, noch ungespeicherte Aenderungen im Formular bleiben
        // unberuehrt, und man bleibt im Bearbeiten-Modus.
        const persistVerses = async () => {
            const quill = ctx.getQuillVerses?.();
            if (!quill || !ctx.workId) return false;
            await new Promise(res => setTimeout(res, 350));   // setupVerseFormatting (debounced) abwarten
            const html = quill.root.innerHTML;
            const ok = await dataService.update('Works', ctx.workId, { Verses: html });
            if (ok && ctx.record) ctx.record.Verses = html;
            if (!ok) notify.error('Could not save the extracted verses — press Save before leaving edit mode.');
            return ok;
        };
        // Im Bearbeiten-Modus nur die Verse sichern; im Ansichtsmodus (kein Save-Knopf) wie bisher komplett.
        const saveVerses = () => (modal.classList.contains('edit-mode') ? persistVerses() : ctx.saveFn?.());

        // Rechtschreib-Warnungen rendern; Klick auf ein Item ersetzt das Wort im Editor (+ speichert)
        const renderSpelling = (spelling) => {
            if (!Array.isArray(spelling) || !spelling.length) { warnBox.hidden = true; warnBox.innerHTML = ''; return; }
            warnBox.hidden = false;
            warnBox.innerHTML = `<div class="averse-spell-title">⚠ Possible typos (${spelling.length})</div>` +
                spelling.map(s => `<button type="button" class="averse-spell-item" data-wrong="${escapeHtml(s.wrong)}" data-sugg="${escapeHtml(s.suggestion)}"><span class="sw-wrong">${escapeHtml(s.wrong)}</span> → <span class="sw-sugg">${escapeHtml(s.suggestion)}</span></button>`).join('') +
                `<div class="averse-spell-hint">Click a suggestion to apply it.</div>`;
            warnBox.querySelectorAll('.averse-spell-item').forEach(it => it.onclick = async () => {
                const quill = ctx.getQuillVerses?.();
                if (!quill) return;
                const wrong = it.dataset.wrong, sugg = it.dataset.sugg;
                const idx = quill.getText().indexOf(wrong);
                if (idx < 0) { it.remove(); return; }
                quill.deleteText(idx, wrong.length);
                quill.insertText(idx, sugg);
                it.remove();
                await saveVerses();
                if (!warnBox.querySelector('.averse-spell-item')) { warnBox.hidden = true; warnBox.innerHTML = ''; }
            });
        };

        btn.onclick = async () => {
            const worksId = ctx.workId;
            if (!worksId) { notify.error('Save the work first, then extract.'); return; }

            const quill = ctx.getQuillVerses?.();
            if (!quill) { notify.error('Verses editor not ready'); return; }
            const inEdit = modal.classList.contains('edit-mode');
            const source = srcSel.value === 'melody' ? 'melody' : 'cantor';
            const srcLabel = source === 'melody' ? 'Melody PDF' : 'Cantor PDF';

            // Editor mit Inhalt → vor Überschreiben fragen
            if (quill.getText().trim() !== '') {
                const { confirm } = await import('/src/core/confirmDialog.js');
                if (!await confirm({ message: `Replace the current verses with the AI extraction from the ${srcLabel}?`, confirmText: 'Replace' })) return;
            }

            // Quell-PDF direkt als Vergleichs-Vorschau einblenden (lädt parallel zur KI)
            showSrcPreview();

            const orig = btn.textContent;
            btn.disabled = true; btn.textContent = `\u{1FA84} Analyzing ${srcLabel}…`;
            try {
                const r = await fetch('/api/psalm-verses-extract.php', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ worksId, source })
                });
                const d = await r.json().catch(() => null);
                if (r.status === 404 && (d?.error === 'NO_SOURCE_FILE' || d?.error === 'NO_CANTOR_FILE')) {
                    notify.warning(`No ${srcLabel} attached to this work. Upload one with file type "${source === 'melody' ? 'Melody' : 'Cantor'}" first.`);
                    return;
                }
                if (!r.ok || !d || !Array.isArray(d.blocks) || !d.blocks.length) {
                    throw new Error(d?.error || `HTTP ${r.status}`);
                }
                // Blöcke als getrennte Absätze (Leerzeile dazwischen) — die bestehende
                // Verse-Formatierung (setupVerseFormatting) übernimmt ℟. + Färbung.
                quill.setText(d.blocks.join('\n\n') + '\n');
                renderSpelling(d.spelling);
                // Sofort sichern: im View-Modus (Feld war leer, kein Save-Knopf) komplett wie bisher,
                // im Bearbeiten-Modus nur die Verse — sonst gingen sie beim Verlassen per Stift verloren.
                if (!inEdit) {
                    await new Promise(res => setTimeout(res, 350));   // setupVerseFormatting (debounced) abwarten
                    await ctx.saveFn?.();
                } else {
                    await persistVerses();
                }
                const sp = d.spelling?.length ? ` — ${d.spelling.length} possible typo(s) flagged` : '';
                notify.success(`${d.blocks.length} verse block${d.blocks.length === 1 ? '' : 's'} extracted from ${srcLabel} and saved${sp} — compare with the preview.`);
            } catch (e) {
                logger.error('[archive-verses-extract] failed:', e);
                notify.error('Verse extraction failed: ' + e.message);
            } finally {
                btn.disabled = false; btn.textContent = orig;
            }
        };
    }
};

// ============================================================
// 17c. ARCHIVE: PDF-VORSCHAU (statisch) — Bild-Vorschau (mit Hover-Lupe) der
// Werk-PDF unter „Liturgical Year — Assigned Sundays" (z. B. Alleluia-Modal).
// params.fileTypes: bevorzugte Datei-Typen in Reihenfolge (Default: Cantor, Melodie).
// ============================================================
behaviorRegistry['archive-pdf-preview'] = {
    label: 'PDF Preview',
    description: 'Inline page preview (hover magnifier) of the work’s PDF below the assigned-Sundays section',
    hasButton: false,
    init(ctx) {
        if (!ctx.isArchive) return;
        const p = ctx.prefix;
        const modal = ctx.dlg;
        if (modal.querySelector('.apdf-static')) return;   // doppelte Init vermeiden

        const prefNames = (ctx.params?.fileTypes || ['Cantor', 'Melody']).map(fileTypeKey);
        const typeName = (id) => String((ctx.fileTypesData || []).find(t => String(t.TypeID) === String(id))?.Type || '');
        const pdfs = (ctx.data?.files || dataService.get('Files') || []).filter(f =>
            String(f.WorksID) === String(ctx.workId) &&
            String(f.FilePath || f.FileName || '').toLowerCase().endsWith('.pdf'));

        // Bevorzugten Datei-Typ wählen, sonst erste PDF des Werks
        let file = null;
        for (const n of prefNames) {
            file = pdfs.find(f => fileTypeKey(typeName(f.FileTypes)) === n) || null;
            if (file) break;
        }
        if (!file) file = pdfs[0] || null;
        if (!file) return;   // keine PDF am Werk → keine Vorschau

        const fname = String(file.FilePath || file.FileName || '').split('/').pop();
        const label = `${typeName(file.FileTypes) || 'PDF'} · ${fname}`;

        // params.target 'column': eigene Notenspalte (layout.previewColumn, vom Renderer nur mit
        // Noten-PDF angelegt) — alle Seiten, die Bilder laden erst beim Hinscrollen (lazy).
        const column = ctx.params?.target === 'column' ? modal.querySelector(`.${p}-preview-col`) : null;
        if (column) {
            // Im Bearbeiten-Modus: ⟲ ⟳ ✂️ in der Kopfzeile (PdfCropRotate) und Seiten loeschen per
            // Doppelklick — markierte Seiten werden rot und beim VERLASSEN des Bearbeiten-Modus
            // (Speichern, Abbrechen, Schliessen — egal wie) endgueltig geloescht, als Server-Job
            // direkt auf Drive (delete_pages), der im Hintergrund weiterlaeuft.
            // Sammelband-Stuecke: nur ihr Seitenbereich, kein Loeschen (sonst verrutschen die anderen).
            const pageStart = ctx.getField(ctx.record, 'PageStart');
            const pageEnd = ctx.getField(ctx.record, 'PageEnd');
            const isPiece = Number(pageStart) > 0;
            const canEdit = authService.canEditArchive();
            const canMark = canEdit && !isPiece;
            const marked = new Set();          // 1-basierte Seitennummern der ganzen Datei
            let box = null;

            const paintMarks = () => {
                box?.querySelectorAll('.apdf-prev-pgwrap').forEach(w => {
                    w.classList.toggle('is-marked', marked.has(Number(w.dataset.page)));
                });
                const info = box?.querySelector('.apdf-prev-marked');
                if (info) {
                    const list = [...marked].sort((a, b) => a - b);
                    info.textContent = list.length
                        ? `🗑 Page${list.length === 1 ? '' : 's'} ${list.join(', ')} will be deleted when you leave edit mode — double-click again to keep.`
                        : '';
                }
            };

            const mountPreview = (bust = '') => {
                // Immer EINE Seite: ‹ › / Pfeiltasten / Mausrad blaettern (nach Drehen/Zuschneiden auf
                // derselben Seite bleiben). Im Bearbeiten markiert ein Doppelklick die gezeigte Seite zum
                // Loeschen. Frueher standen im Bearbeiten alle Seiten untereinander — das schob den
                // ganzen Dialog in die Laenge (Nutzerwunsch 09.10.2026).
                const keep = box?.current?.() || 0;
                box = buildPdfPreviewBox(ctx.workId, fname, label, 'apdf-static',
                    { closable: false, bust, single: true, start: keep, maxPages: 60,
                      from: isPiece ? pageStart : 1, to: isPiece ? pageEnd : 0 });
                box.addEventListener('apdf-page', paintMarks);
                if (canEdit) {
                    const tools = document.createElement('span');
                    tools.className = 'apdf-prev-tools edit-only';
                    tools.innerHTML = `
                        <button type="button" data-apdf="rotl" title="Rotate left & save">⟲</button>
                        <button type="button" data-apdf="rotr" title="Rotate right & save">⟳</button>
                        <button type="button" data-apdf="crop" title="Crop — with preview">✂️</button>`;
                    box.querySelector('.apdf-prev-h').appendChild(tools);
                    tools.addEventListener('click', async (e) => {
                        const b = e.target.closest('[data-apdf]');
                        if (!b) return;
                        const { rotatePdfAndSave, openPdfCropModal } = await import('/src/components/PdfCropRotate.js');
                        const reload = () => mountPreview(String(Date.now()));
                        if (b.dataset.apdf === 'crop') {
                            openPdfCropModal({ worksId: ctx.workId, fileName: fname, pageStart, pageEnd, onSaved: reload });
                            return;
                        }
                        tools.querySelectorAll('button').forEach(x => { x.disabled = true; });
                        const ok = await rotatePdfAndSave({ worksId: ctx.workId, fileName: fname, pageStart, pageEnd,
                            delta: b.dataset.apdf === 'rotl' ? -90 : 90 });
                        tools.querySelectorAll('button').forEach(x => { x.disabled = false; });
                        if (ok) reload();
                    });
                }
                if (canMark) {
                    const hint = document.createElement('div');
                    hint.className = 'apdf-prev-hint edit-only';
                    hint.innerHTML = 'Scroll or use ‹ › to turn pages. Double-click a page to delete it. <span class="apdf-prev-marked"></span>';
                    box.querySelector('.apdf-prev-h').after(hint);
                    box.addEventListener('dblclick', (e) => {
                        if (!modal.classList.contains('edit-mode')) return;
                        const w = e.target.closest('.apdf-prev-pgwrap');
                        if (!w) return;
                        e.preventDefault();
                        const pg = Number(w.dataset.page);
                        if (marked.has(pg)) marked.delete(pg); else marked.add(pg);
                        paintMarks();
                    });
                }
                // Nur die Vorschau-Box ersetzen — der Scores-Block eines Sammelbands haengt mit in der Spalte.
                const old = column.querySelector('.apdf-static');
                if (old) old.replaceWith(box); else column.prepend(box);
                paintMarks();
            };

            // Markierte Seiten loeschen — laeuft als Job weiter, auch wenn der Dialog schon zu ist.
            let flushing = false;
            const flushDeletes = async () => {
                if (flushing || !marked.size) return;
                flushing = true;
                const pages = [...marked].sort((a, b) => a - b);
                marked.clear();
                paintMarks();
                try {
                    let total = Number(box?.dataset.pages) || 0;
                    if (!total) {
                        const r = await fetch(`/api/score-thumb.php?worksId=${encodeURIComponent(ctx.workId)}&file=${encodeURIComponent(fname)}&count=1`, { credentials: 'same-origin' });
                        total = Number((await r.json()).pages) || 0;
                    }
                    if (!total) throw new Error('Page count unknown — nothing deleted.');
                    if (pages.length >= total) throw new Error('You cannot delete every page.');
                    notify.info(`Deleting ${pages.length} page${pages.length === 1 ? '' : 's'} in the background…`);
                    const { deletePagesOnDrive } = await import('/src/core/archive-completion/pdf-tools.js');
                    const res = await deletePagesOnDrive({ workId: ctx.workId, file: fname, pages, expectedPages: total });
                    if (!res?.ok) throw new Error(res?.error || 'Deleting pages failed');
                    notify.success(`${pages.length} page${pages.length === 1 ? '' : 's'} deleted`);
                    if (modal.isConnected) mountPreview(String(Date.now()));
                } catch (err) {
                    logger.error('[archive-pdf-preview] delete pages failed:', err);
                    notify.error(`Pages not deleted: ${err.message}`);
                } finally {
                    flushing = false;
                }
            };

            // Bearbeiten-Modus verlassen (Speichern oder Abbrechen) …
            // Jeder Wechsel baut die Spalte neu (Einzelseite ↔ Scroll-Liste).
            let wasEdit = modal.classList.contains('edit-mode');
            new MutationObserver(() => {
                const isEdit = modal.classList.contains('edit-mode');
                if (isEdit === wasEdit) return;
                if (wasEdit) flushDeletes();
                wasEdit = isEdit;
                mountPreview();
            }).observe(modal, { attributes: true, attributeFilter: ['class'] });
            // … oder den Dialog im Bearbeiten-Modus schliessen (×, ESC)
            modal.addEventListener('modal-closed', () => flushDeletes());

            const onKey = (e) => {
                if (!modal.isConnected) { document.removeEventListener('keydown', onKey); return; }
                const d = { ArrowLeft: -1, ArrowRight: 1, PageUp: -1, PageDown: 1 }[e.key];
                if (!d || e.altKey || e.ctrlKey || e.metaKey || !box?.step) return;
                const t = e.target;
                if (t?.closest?.('input, textarea, select, [contenteditable="true"], .ql-editor')) return;
                if (document.getElementById('cropModalOverlay')) return;            // Zuschneiden offen
                const top = modalManager.stack?.[modalManager.stack.length - 1]?.element;
                if (top && top !== modal) return;                                   // anderer Dialog oben
                e.preventDefault();
                box.step(d);
            };
            document.addEventListener('keydown', onKey);
            modal.addEventListener('modal-closed', () => document.removeEventListener('keydown', onKey));

            mountPreview();
            modal.addEventListener('archive-score-changed', () => mountPreview(String(Date.now())));
            return;
        }
        const box = buildPdfPreviewBox(ctx.workId, fname, label, 'apdf-static');
        const anchor = modal.querySelector(`.${p}-occasions`);
        if (anchor) anchor.after(box);
        else modal.querySelector(`.${p}-right`)?.appendChild(box);
    }
};

// ============================================================
// 18. ARCHIVE: ALLELUIA REFRAIN
// ============================================================
// ============================================================
// Tune-Picker: Suche über Lied- ODER Tune-Namen → setzt TunesID
// ============================================================
behaviorRegistry['archive-tune-picker'] = {
    label: 'Tune Picker',
    description: 'Searchable tune assignment by hymn name or tune name',
    hasButton: false,
    async init(ctx) {
        if (!ctx.isArchive) return;
        const modal = ctx.dlg;
        const { esc: escFn } = await import('/src/core/archive-helpers.js');

        const search = modal.querySelector('.atune-search');
        const hidden = modal.querySelector('#dm-tune');
        const dropdown = modal.querySelector('.atune-dropdown');
        const current = modal.querySelector('.atune-current');
        const dataEl = modal.querySelector('.atune-data');
        if (!search || !hidden || !dropdown) return;

        let opts = [];
        try { opts = JSON.parse(dataEl?.textContent || '[]'); } catch (e) { /* ignore */ }

        const tuneNameFor = (tid) => {
            const t = opts.find(o => o.t === tid && o.g === 'Tune');
            return t ? t.l : (opts.find(o => o.t === tid)?.l || '');
        };

        const render = (filter = '') => {
            const f = filter.trim().toLowerCase();
            const list = (f ? opts.filter(o => o.l.toLowerCase().includes(f)) : opts).slice(0, 80);
            dropdown.innerHTML = list.length
                ? list.map(o => `<div class="atune-option" data-i="${opts.indexOf(o)}">${escFn(o.l)}<span class="atune-tag">${o.g}</span></div>`).join('')
                : `<div class="atune-option atune-empty">No results</div>`;
            dropdown.querySelectorAll('.atune-option[data-i]').forEach(opt => {
                // mousedown statt click → feuert vor blur
                opt.addEventListener('mousedown', (e) => {
                    e.preventDefault();
                    const o = opts[+opt.dataset.i];
                    if (!o) return;
                    hidden.value = o.t;
                    search.value = o.l;
                    if (current) current.innerHTML = 'Assigned tune: <strong>' + escFn(tuneNameFor(o.t)) + '</strong>';
                    dropdown.classList.remove('open');
                });
            });
        };

        search.addEventListener('focus', () => { if (search.disabled) return; render(search.value); dropdown.classList.add('open'); });
        search.addEventListener('input', () => { render(search.value); dropdown.classList.add('open'); });
        search.addEventListener('blur', () => setTimeout(() => dropdown.classList.remove('open'), 200));
    }
};

behaviorRegistry['archive-alleluia-refrain'] = {
    label: 'Alleluia Refrain',
    description: 'Searchable dropdown with PDF preview for alleluia refrain selection',
    hasButton: false,
    async init(ctx) {
        if (!ctx.isArchive) return;
        const p = ctx.prefix;
        const modal = ctx.dlg;
        const { formatDurationForDisplay: fmtDur, esc: escFn } = await import('/src/core/archive-helpers.js');

        const refrainSearch = modal.querySelector(`.${p}-refrain-search`);
        const refrainHidden = modal.querySelector('#dm-alleluia-refrain');
        const refrainDropdown = modal.querySelector(`.${p}-refrain-dropdown`);
        const refrainPreview = modal.querySelector(`.${p}-refrain-preview`);
        const refrainDataEl = modal.querySelector('#dm-alleluia-refrain-data');

        if (!refrainSearch || !refrainDropdown || !refrainHidden) return;

        // Dropdown + Preview an <body> umhängen: das Detail-Modal hat overflow:hidden und
        // wird (gestapelt über dem Service-Modal) vom Modal-Manager auf feste Maße geklemmt —
        // dadurch landete das position:fixed-Dropdown sonst außerhalb des Modals. Direkt an
        // <body> hängen löst das stabil (kein Containing-Block-/Overflow-Vorfahre mehr).
        document.body.appendChild(refrainDropdown);
        if (refrainPreview) document.body.appendChild(refrainPreview);

        // Geometrie hier berechnen — Sichtzustände laufen über CSS-Klassen (.open/.visible).
        // UI-Zoom (html { zoom: 0.85 }): sichtbare Rechtecke → Layout-Pixel (wie SearchableSelect)
        const uiZoom = () => parseFloat(getComputedStyle(document.documentElement).zoom) || 1;
        const zrect = (el) => { const z = uiZoom(), r = el.getBoundingClientRect(); return { left: r.left / z, right: r.right / z, top: r.top / z, bottom: r.bottom / z, width: r.width / z }; };
        const positionDropdown = () => {
            const r = zrect(refrainSearch);
            const vh = window.innerHeight / uiZoom();
            const below = vh - r.bottom - 8;
            const above = r.top - 8;
            const openUp = below < 200 && above > below;
            refrainDropdown.style.left = `${r.left}px`;
            refrainDropdown.style.width = `${r.width}px`;
            refrainDropdown.style.maxHeight = `${Math.max(140, Math.min(320, openUp ? above : below))}px`;
            if (openUp) {
                refrainDropdown.style.top = 'auto';
                refrainDropdown.style.bottom = `${vh - r.top + 4}px`;
            } else {
                refrainDropdown.style.bottom = 'auto';
                refrainDropdown.style.top = `${r.bottom + 4}px`;
            }
        };
        const positionPreview = () => {
            if (!refrainPreview) return;
            const d = zrect(refrainDropdown);
            const vw = window.innerWidth / uiZoom();
            const spaceRight = vw - d.right - 8, spaceLeft = d.left - 8;
            // Nie über die Liste: rechts daneben, sonst links; bei wenig Platz schmaler statt überlappend
            const w = Math.max(200, Math.min(320, Math.max(spaceRight, spaceLeft) - 8));
            const left = (spaceRight >= 328 || spaceRight >= spaceLeft) ? d.right + 8 : Math.max(8, d.left - w - 8);
            refrainPreview.style.width = `${w}px`;
            refrainPreview.style.left = `${left}px`;
            refrainPreview.style.top = `${d.top}px`;
        };
        const onReposition = () => {
            if (refrainDropdown.classList.contains('open')) positionDropdown();
            if (refrainPreview?.classList.contains('visible')) positionPreview();
        };
        window.addEventListener('scroll', onReposition, true);
        window.addEventListener('resize', onReposition);

        let refrainWorksData = [];
        try { refrainWorksData = JSON.parse(refrainDataEl?.textContent || '[]'); } catch (e) { }

        // Auto-refresh dropdown when works data changes
        const refreshRefrainData = () => {
            try {
                const allWorks = ctx.worksData || [];
                const categories = ctx.categoryData || [];
                const liturgyCat = categories.find(c => (c.Category || '').toLowerCase() === 'liturgy');
                const liturgyCatId = liturgyCat ? String(liturgyCat.CategoryID) : '3';
                const filtered = allWorks.filter(w => {
                    if (String(w.CategoryID) !== liturgyCatId) return false;
                    return (w.Tags || '').toUpperCase().includes('ALLELUIA');
                }).sort((a, b) => (a.Title || '').localeCompare(b.Title || ''));
                refrainWorksData = filtered.map(w => ({
                    id: w.WorksID || w.Id,
                    title: w.Title || 'Untitled',
                    composerId: w.ComposerID,
                    key: w.Key,
                    duration: w.Duration
                }));
                renderOptions(refrainSearch.value);
            } catch (e) { /* ignore */ }
        };
        const onWorksUpdated = () => refreshRefrainData();
        window.addEventListener('worksData-updated', onWorksUpdated);

        // Cleanup listener when modal is removed
        const observer = new MutationObserver(() => {
            if (!document.contains(modal)) {
                window.removeEventListener('worksData-updated', onWorksUpdated);
                window.removeEventListener('scroll', onReposition, true);
                window.removeEventListener('resize', onReposition);
                // an <body> umgehängte Elemente mit aufräumen (sonst bleiben sie verwaist).
                refrainDropdown.remove();
                refrainPreview?.remove();
                observer.disconnect();
            }
        });
        observer.observe(document.body, { childList: true, subtree: true });

        const getComposerNameLocal = (composerId) => {
            const c = (ctx.composerData || []).find(x => String(x.ComposerID) === String(composerId));
            if (!c) return '\u2013';
            const l = (c.LastName || '').trim();
            const f = (c.FirstName || '').trim();
            return l && f && l !== 'Anonymous' ? `${l}, ${f}` : l || f || '\u2013';
        };

        const getPdfFile = (workId) => {
            return (ctx.filesData || []).find(f =>
                String(f.WorksID) === String(workId) &&
                (f.FileName || '').toLowerCase().endsWith('.pdf')
            );
        };

        const showPreview = (workId) => {
            if (!refrainPreview) return;
            const work = refrainWorksData.find(w => String(w.id) === String(workId));
            if (!work) { refrainPreview.classList.remove('visible'); return; }
            const pdfFile = getPdfFile(workId);
            const pdfHtml = pdfFile
                ? `<div class="${p}-refrain-preview-pdf"><iframe src="/src/server/download.php?worksId=${workId}&file=${encodeURIComponent(pdfFile.FileName)}#view=Fit&toolbar=0&navpanes=0&scrollbar=0"></iframe></div>`
                : `<div class="${p}-refrain-preview-nopdf">No PDF available</div>`;
            refrainPreview.innerHTML = `
                <div class="${p}-refrain-preview-title">${escFn(work.title)}</div>
                <div class="${p}-refrain-preview-info"><strong>Composer:</strong> ${escFn(getComposerNameLocal(work.composerId))}</div>
                ${work.key ? `<div class="${p}-refrain-preview-info"><strong>Key:</strong> ${escFn(work.key)}</div>` : ''}
                ${work.duration ? `<div class="${p}-refrain-preview-info"><strong>Duration:</strong> ${escFn(fmtDur(work.duration))}</div>` : ''}
                ${pdfHtml}
            `;
            refrainPreview.classList.add('visible');
            positionPreview();
        };

        // Set initial value
        if (refrainHidden.value) {
            const selected = refrainWorksData.find(w => String(w.id) === String(refrainHidden.value));
            if (selected) refrainSearch.value = selected.title;
        }

        // Render options
        const renderOptions = (filter = '') => {
            const filterLower = filter.toLowerCase();
            const filtered = refrainWorksData.filter(w => w.title.toLowerCase().includes(filterLower));
            refrainDropdown.innerHTML = filtered.length
                ? filtered.map(w => `<div class="${p}-refrain-option${String(w.id) === refrainHidden.value ? ' selected' : ''}" data-id="${w.id}">${escFn(w.title)}</div>`).join('')
                : `<div class="${p}-refrain-option" style="color:#999;cursor:default;">No results</div>`;

            refrainDropdown.querySelectorAll(`.${p}-refrain-option[data-id]`).forEach(opt => {
                opt.addEventListener('mouseenter', () => showPreview(opt.dataset.id));
                opt.addEventListener('click', () => {
                    refrainHidden.value = opt.dataset.id;
                    refrainSearch.value = opt.textContent.trim();
                    refrainDropdown.classList.remove('open');
                    refrainPreview.classList.remove('visible');
                    refrainDropdown.querySelectorAll(`.${p}-refrain-option`).forEach(o => o.classList.remove('selected'));
                    opt.classList.add('selected');
                });
            });
        };

        refrainSearch.addEventListener('focus', () => {
            if (refrainSearch.disabled) return;
            renderOptions(refrainSearch.value);
            refrainDropdown.classList.add('open');
            positionDropdown();
        });
        refrainSearch.addEventListener('input', () => {
            renderOptions(refrainSearch.value);
            refrainDropdown.classList.add('open');
            positionDropdown();
        });
        refrainSearch.addEventListener('blur', () => {
            setTimeout(() => {
                refrainDropdown.classList.remove('open');
                refrainPreview.classList.remove('visible');
                if (refrainHidden.value) {
                    const sel = refrainWorksData.find(w => String(w.id) === refrainHidden.value);
                    if (sel) refrainSearch.value = sel.title;
                }
            }, 250);
        });

        // Keyboard nav
        refrainSearch.addEventListener('keydown', (e) => {
            const options = refrainDropdown.querySelectorAll(`.${p}-refrain-option[data-id]`);
            const current = refrainDropdown.querySelector(`.${p}-refrain-option.highlighted`);
            let index = Array.from(options).indexOf(current);

            if (e.key === 'ArrowDown') {
                e.preventDefault();
                if (current) current.classList.remove('highlighted');
                index = Math.min(index + 1, options.length - 1);
                if (options[index]) { options[index].classList.add('highlighted'); options[index].scrollIntoView({ block: 'nearest' }); showPreview(options[index].dataset.id); }
            } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                if (current) current.classList.remove('highlighted');
                index = Math.max(index - 1, 0);
                if (options[index]) { options[index].classList.add('highlighted'); options[index].scrollIntoView({ block: 'nearest' }); showPreview(options[index].dataset.id); }
            } else if (e.key === 'Enter') {
                e.preventDefault();
                const highlighted = refrainDropdown.querySelector(`.${p}-refrain-option.highlighted`);
                if (highlighted && highlighted.dataset.id) highlighted.click();
            } else if (e.key === 'Escape') {
                refrainDropdown.classList.remove('open');
                refrainPreview.classList.remove('visible');
            }
        });

        refrainDropdown.addEventListener('mouseleave', () => {
            refrainPreview.classList.remove('visible');
        });

        // Eye button (PDF preview via PdfAnnotator)
        const eyeBtn = modal.querySelector('#dm-refrain-eye');
        if (eyeBtn) {
            eyeBtn.onclick = async () => {
                const wId = refrainHidden.value;
                if (!wId) { notify.info('Please select a refrain first'); return; }
                const work = (ctx.worksData || []).find(w => String(w.WorksID || w.Id) === String(wId));
                const title = work?.Title || 'Alleluia Refrain';
                try {
                    const { PdfPreviewSimple } = await import('/src/components/PdfPreviewSimple.js');
                    new PdfPreviewSimple().showForWork(wId, title);
                } catch (error) {
                    logger.error('Failed to open PDF preview:', error);
                    const pdfFile = getPdfFile(wId);
                    if (pdfFile) {
                        window.open(`/src/server/download.php?worksId=${wId}&file=${encodeURIComponent(pdfFile.FileName)}`, '_blank');
                    } else {
                        notify.info('No PDF available for this refrain');
                    }
                }
            };
        }
    }
};

