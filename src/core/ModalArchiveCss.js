/**
 * src/core/ModalArchiveCss.js — Archiv-Detail-Modal CSS-Erzeugung.
 * Aus ModalLayoutRenderer.js extrahiert (Modal-Split #1). Reine Funktion:
 * nimmt ein Layout, injiziert einen <style>-Block. Keine Modul-Globals.
 */

/**
 * Kurzname einer Datei für die Scores-Liste (16.11.2026) — nur Anzeige, die Datei heißt weiter wie gespeichert.
 * „Instrumental Part - Alleluia! Sing to Jesus - Trumpet I (1821).pdf" → „Trumpet I";
 * „Rehearsal Track - … - Alto 1 (1821).mp3" → „Alto 1"; nichts übrig (Octavo, Full Score) → Typname.
 */
export function shortScoreFileLabel(f, typeName, workTitle) {
    const name = String(f?.FileName || '');
    const norm = (x) => String(x || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
    let s = name.replace(/\.[a-z0-9]{2,5}$/i, '').replace(/\s*\(\d+\)\s*$/, '');
    const wid = String(f?.WorksID ?? '');
    if (/^\d+$/.test(wid)) while (s.endsWith(` (${wid})`)) s = s.slice(0, -(wid.length + 3)).trim();   // Werk-ID doppelt im Namen
    const dup = (s.match(/\s(\(\d+\))$/) || [])[1] || '';            // „(2)" bei gleichnamigen Stimmen behalten
    if (dup) s = s.slice(0, -dup.length).trim();
    let segs = s.split(' - ');
    if (segs.length > 1 && norm(segs[0]) === norm(typeName)) segs.shift();
    const t = norm(workTitle);
    if (t) for (let i = segs.length; i >= 1; i--) if (norm(segs.slice(0, i).join(' - ')) === t) { segs = segs.slice(i); break; }
    s = segs.join(' - ').trim();
    if (/^(orchestra|instrumental part)$/i.test(typeName || '') && f?.Instrument) s = f.Instrument;
    if (!s) s = typeName && typeName !== 'Doc' ? typeName : name;
    return dup ? `${s} ${dup}` : s;
}

export function injectArchiveCSS(layout) {
    const { name, headerGradient, accentColor, modalWidth = '900px', modalMaxHeight = '90vh' } = layout;
    const cssId = `${name}-detail-css`;
    const existing = document.getElementById(cssId);
    if (existing) existing.remove(); // immer neu injizieren damit Größenänderungen sofort greifen

    const p = name.replace('archive-', '').charAt(0) + 'dm';
    const style = document.createElement('style');
    style.id = cssId;
    style.textContent = `
        .${name}-detail-modal { position: fixed; inset: 0; display: none;   /* Abdunklung: Backdrop des modal-managers, sonst zwei Lagen uebereinander */ align-items: center; justify-content: center; z-index: 1000; padding: 20px; }
        .${name}-detail-modal.modal-active { display: flex; }
        .${name}-detail-box { background: #fff; border-radius: 12px; width: ${modalWidth}; max-width: 98vw; max-height: ${modalMaxHeight}; display: flex; flex-direction: column; box-shadow: 0 20px 60px rgba(0,0,0,0.3); overflow: hidden; }
        .${name}-detail-header { background: linear-gradient(135deg, ${headerGradient}); color: #fff; padding: 16px 20px; display: flex; align-items: center; gap: 12px; }
        .${name}-detail-header .cat-badge { background: rgba(0,0,0,0.12); padding: 4px 10px; border-radius: 12px; font-size: 11px; font-weight: 600; text-transform: uppercase; }
        .${name}-detail-header .cat-badge-select { background: rgba(0,0,0,0.12); color: #fff; padding: 4px 22px 4px 10px; border-radius: 12px; font-size: 11px; font-weight: 600; text-transform: uppercase; border: 1px solid rgba(255,255,255,0.3); cursor: pointer; appearance: none; -webkit-appearance: none; background-image: url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='10' height='6' viewBox='0 0 10 6'><path fill='white' d='M0 0l5 6 5-6z'/></svg>"); background-repeat: no-repeat; background-position: right 6px center; }
        .${name}-detail-header .cat-badge-select option { color: #333; text-transform: none; }
        .${name}-detail-header .cat-badge-select:hover { background-color: rgba(255,255,255,0.3); }
        .${name}-detail-header .cat-badge-select:focus { outline: 2px solid #64748b; outline-offset: 1px; }
        .${name}-detail-header h2 { flex: 1; margin: 0; font-size: 18px; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
        .${name}-detail-header .hdr-btn { width: 32px; height: 32px; background: rgba(0,0,0,0.10); border: none; border-radius: 6px; color: #fff; font-size: 14px; cursor: pointer; }
        .${name}-detail-header .hdr-btn:hover { background: rgba(255,255,255,0.25); }
        .${name}-detail-header .hdr-btn.del:hover { background: #e53935; }
        .${name}-detail-header .close-btn { width: 32px; height: 32px; background: rgba(0,0,0,0.10); border: none; border-radius: 6px; color: #fff; font-size: 20px; cursor: pointer; display: flex; align-items: center; justify-content: center; }
        .${name}-detail-body { flex: 1; overflow-y: auto; padding: 20px; background: #f5f7fa; }
        .${name}-detail-footer { padding: 14px 20px; background: #fff; border-top: 1px solid #e0e0e0; display: none; justify-content: flex-end; gap: 10px; }
        .${name}-detail-modal.edit-mode .${name}-detail-footer { display: flex; }
        .${name}-detail-modal:not(.edit-mode) .edit-only { display: none; }
        .${name}-detail-modal.edit-mode .view-only { display: none; }
        /* Nur-Lese-Archiv (Permission \`Archive\` ohne Admin/Complete/MusicEditor):
           auch die Bedienelemente ausblenden, die im View-Modus sichtbar bleiben
           (Upload, Link anlegen, Editionen/Stücke pflegen, Anhänge löschen).
           Serverseitig gespiegelt in api/table-acl.php. */
        .${name}-detail-modal.archive-readonly .${p}-add-link,
        .${name}-detail-modal.archive-readonly .${p}-ed-edit-btn,
        .${name}-detail-modal.archive-readonly .pc-add,
        .${name}-detail-modal.archive-readonly [data-pc-del],
        .${name}-detail-modal.archive-readonly [data-pc-edit],
        .${name}-detail-modal.archive-readonly .occf-drop,
        .${name}-detail-modal.archive-readonly .occf-del { display: none !important; }
        .${p}-layout { display: grid; grid-template-columns: 1fr 280px; gap: 24px; }
        .${p}-left, .${p}-right { display: flex; flex-direction: column; gap: 14px; }
        /* Sammelband-Haupteintrag: keine rechte Spalte (Links, Description, Flags, Lizenz gehoeren zu den Stuecken) */
        .${p}-layout.is-album { grid-template-columns: minmax(0, 1fr); }
        .${p}-layout.is-album .${p}-right { display: none; }
        .${p}-preview-col > .${p}-docs { margin: 10px 0 0; justify-content: flex-start; }
        .${p}-row-2 { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
        .${p}-row-2 .small { max-width: 100px; }
        .${p}-row-3 { display: grid; grid-template-columns: 1fr 1fr 1fr; gap: 12px; }
        @media (max-width: 650px) { .${p}-layout { grid-template-columns: 1fr; } .${p}-right { order: -1; } }${layout.previewColumn ? `
        /* Notenvorschau als dritte Spalte (layout.previewColumn; Spalte gibt es nur mit Noten-PDF →
           .has-preview). Bleibt beim Scrollen stehen und scrollt ihre Seiten selbst. Ist das
           Fenster zu schmal, faellt sie weg und das Modal hat wieder seine normale Breite. */
        .${name}-detail-box.has-preview { width: min(1460px, 98vw); }
        .${name}-detail-box.has-preview .${p}-layout { grid-template-columns: minmax(0, 1fr) 280px 340px; }
        .${name}-detail-box.has-preview .${p}-layout.is-album { grid-template-columns: minmax(0, 1fr) 340px; }
        .${p}-preview-col { position: sticky; top: 0; align-self: start; max-height: calc(${modalMaxHeight} - 150px); overflow-y: auto; }
        .${p}-preview-col .apdf-preview { margin-top: 0; }
        @media (max-width: 1300px) {
            .${name}-detail-box.has-preview { width: ${modalWidth}; }
            .${name}-detail-box.has-preview .${p}-layout { grid-template-columns: 1fr 280px; }
            .${p}-preview-col { display: none; }
        }
        @media (max-width: 650px) { .${name}-detail-box.has-preview .${p}-layout { grid-template-columns: 1fr; } }` : ''}
        .${p}-field { display: flex; flex-direction: column; gap: 4px; }
        .${p}-field-wide { grid-column: 1 / -1; }
        .${p}-links-status { display: flex; flex-direction: column; gap: 14px; }
        .${name}-detail-modal:not(.edit-mode) .${p}-links-status { display: grid; grid-template-columns: 1fr 1fr; gap: 10px 14px; align-items: start; }
        .${name}-detail-modal:not(.edit-mode) .${p}-links-status .${p}-field-wide { grid-column: auto; }
        .${name}-detail-modal:not(.edit-mode) .${p}-links-status .${p}-field-wide.view-only { grid-column: 1 / -1; }
        .${p}-field-head { display: flex; align-items: flex-start; gap: 8px; }
        .${p}-field-head label { flex: 1; }
        .${p}-lic-read { flex-shrink: 0; font: inherit; font-size: 11px; font-weight: 600; padding: 3px 8px; border: 1px solid var(--hairline, #ddd); border-radius: 6px; background: var(--card-bg, #fff); color: inherit; cursor: pointer; white-space: nowrap; }
        .${p}-lic-read:hover { border-color: var(--brand-gold, #CC9500); }
        .${p}-lic-read:disabled { opacity: .6; cursor: default; }
        .${p}-field-hint { text-transform: none; letter-spacing: 0; font-weight: 400; color: var(--color-text-muted, #94A3B8); }
        .${p}-field label { font-size: 11px; font-weight: 600; color: #666; text-transform: uppercase; letter-spacing: 0.5px; }
        .${p}-field-labelrow { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 8px; }
        .atune-select-row { display: flex; align-items: center; gap: 6px; }
        .atune-select-row select { flex: 1 1 auto; min-width: 0; }
        .atune-new-btn { flex: 0 0 auto; background: ${accentColor}; color: #fff; border: none; border-radius: 6px; padding: 8px 10px; font-size: 12px; font-weight: 600; cursor: pointer; white-space: nowrap; }
        .atune-new-btn:hover { filter: brightness(1.08); }
        .${p}-field input, .${p}-field select, .${p}-field textarea { padding: 10px 12px; border: 1px solid #ddd; border-radius: 6px; font-size: 14px; background: #fff; color: #333; font-family: inherit; }
        .${p}-field input:focus, .${p}-field select:focus, .${p}-field textarea:focus { outline: none; border-color: ${accentColor}; box-shadow: 0 0 0 3px ${accentColor}22; }
        .${p}-field input:disabled, .${p}-field select:disabled, .${p}-field textarea:disabled { background: transparent; border-color: transparent; color: #333; resize: none; }
        .${p}-field input.title-input { font-size: 16px; font-weight: 500; }
        .${p}-field textarea { resize: vertical; min-height: 80px; }
        .${p}-divider { grid-column: 1 / -1; display: flex; align-items: center; gap: 10px; margin: 8px 0; }
        .${p}-divider::before, .${p}-divider::after { content: ''; flex: 1; height: 1px; background: #ddd; }
        .${p}-divider span { font-size: 11px; color: #888; text-transform: uppercase; letter-spacing: 1px; }
        .${p}-tags { display: flex; flex-wrap: wrap; gap: 8px; padding: 10px; background: #fff; border: 1px solid #ddd; border-radius: 6px; min-height: 44px; }
        .${p}-tags-edit { background: #fff; border: 1px solid #ddd; border-radius: 6px; padding: 10px; min-height: 44px; }
        .${p}-tag { padding: 5px 12px; background: #eee; border: 1px solid #ddd; border-radius: 16px; font-size: 12px; color: #555; cursor: pointer; transition: all 0.15s; }
        .${p}-tag:hover { border-color: ${accentColor}; color: ${accentColor}; }
        .${p}-tag.active { background: ${accentColor}22; border-color: ${accentColor}; color: ${accentColor}; }
        .${name}-detail-modal:not(.edit-mode) .${p}-tag:not(.active) { display: none; }
        .${name}-detail-modal:not(.edit-mode) .${p}-tags { background: transparent !important; border: none !important; padding: 0; min-height: 0; }
        .${name}-detail-modal.edit-mode .tags-empty { display: none; }
        .empty-dash { color: #999; font-size: 14px; }
        .${p}-links { min-height: 20px; }
        .${p}-links.has-links { background: #fff; border: 1px solid #ddd; border-radius: 6px; padding: 12px; }
        .${p}-links-player { width: 100%; aspect-ratio: 16/9; background: #000; border-radius: 6px; margin-bottom: 10px; display: none; }
        .${p}-links-player iframe { width: 100%; height: 100%; border: 0; border-radius: 6px; }
        .${p}-links-list { display: flex; flex-direction: column; gap: 6px; }
        .${p}-links-list a { color: ${accentColor}; text-decoration: none; font-size: 13px; cursor: pointer; padding: 4px 8px; border-radius: 4px; transition: background 0.15s; }
        .${p}-links-list a:hover { text-decoration: none; background: ${accentColor}15; }
        .${p}-links-list a.active-link { background: ${accentColor}22; font-weight: 500; }
        .${p}-add-link { margin-top: 10px; padding: 8px; width: 100%; background: transparent; border: 1px dashed #ccc; border-radius: 6px; color: #666; font-size: 12px; cursor: pointer; }
        .${p}-add-link:hover { border-color: ${accentColor}; color: ${accentColor}; }
        .${name}-detail-modal:not(.edit-mode) .${p}-links.has-links .${p}-add-link { display: none; }
        .${p}-recordings { display: flex; flex-direction: column; gap: 10px; }
        .${p}-recording { display: flex; flex-direction: column; gap: 4px; padding: 8px; background: ${accentColor}10; border-radius: 6px; }
        .${p}-recording-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
        .${p}-recording-label { font-size: 12px; color: #555; font-weight: 500; flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
        .${p}-recording-download { text-decoration: none; font-size: 16px; line-height: 1; padding: 2px 6px; border-radius: 4px; color: ${accentColor}; transition: background 0.15s; }
        .${p}-recording-download:hover { background: ${accentColor}22; }
        .${p}-recording audio { width: 100%; height: 32px; }
        .${p}-recording video { width: 100%; max-height: 240px; background: #000; border-radius: 4px; }
        .${p}-recording.compact { padding: 4px 8px; gap: 2px; }
        .${p}-recording.compact audio { height: 28px; }
        .${name}-detail-modal:not(.edit-mode) .${p}-status-block.is-empty { display: none; }
        .${name}-detail-modal:not(.edit-mode) .${p}-links-status.is-empty { display: none; }
        .${name}-detail-modal:not(.edit-mode) .${p}-links-status .${p}-field-hint { display: none; }
        .${p}-status-grid { align-items: start; }
        .${p}-track-chips { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 6px; }
        .${p}-track-chip { padding: 6px 8px; border: 1px solid ${accentColor}33; border-radius: 6px; background: ${accentColor}10; color: #444; font-size: 12px; font-weight: 500; text-align: left; cursor: pointer; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
        .${p}-track-chip:hover { border-color: ${accentColor}; color: ${accentColor}; }
        .${p}-track-chip.playing { background: ${accentColor}; border-color: ${accentColor}; color: #fff; }
        .${p}-track-player { display: flex; align-items: center; gap: 6px; margin-top: 6px; }
        .${p}-track-player[hidden] { display: none; }
        .${p}-track-player audio { flex: 1; min-width: 0; height: 32px; }
        .${p}-recording.compact video { max-height: 160px; }
        .${p}-docs { display: flex; gap: 10px; flex-wrap: wrap; }
        .${name}-detail-modal:not(.edit-mode) .${p}-docs { margin-top: 5px; }
        .${p}-docs .btn { padding: 10px 16px; border-radius: 6px; font-size: 13px; cursor: pointer; border: 1px solid #ddd; background: #fff; color: #333; }
        .${p}-docs .btn:hover { background: #f5f5f5; }
        .${p}-docs .badge { background: ${accentColor}22; color: ${accentColor}; padding: 2px 8px; border-radius: 10px; font-size: 11px; font-weight: 600; margin-left: 6px; }
        .${p}-btn { padding: 10px 20px; border: none; border-radius: 6px; font-size: 14px; font-weight: 500; cursor: pointer; }
        .${p}-btn.primary { background: ${accentColor}; color: #fff; }
        .${p}-btn.primary:hover { filter: brightness(0.9); }
        .${p}-btn.secondary { background: #eee; color: #333; }
        .${p}-btn.secondary:hover { background: #ddd; }
        /* Abdunkeln macht der modal-manager (eine Lage, ueber dem Werk-Modal) — die
           Klick-Flaeche selbst bleibt durchsichtig, sonst liegt Grau auf Grau. */
        /* Alle Archiv-Dialoge: Ja/Nein-Felder ohne Wert („–") stehen in der Ansicht nur im Weg.
           Im Bearbeiten-Modus sind sie wieder da (ModalLayoutRenderer refreshUnsetFlags). */
        .${name}-detail-modal:not(.edit-mode) .${p}-field.is-unset { display: none; }

        .${p}-sub-modal { position: fixed; inset: 0; background: transparent; display: none; align-items: center; justify-content: center; z-index: 1100; }
        .${p}-sub-modal.modal-active { display: flex; }
        .${p}-sub-box { background: #fff; border-radius: 10px; width: 720px; max-width: 95vw; max-height: 85vh; overflow-y: auto; box-shadow: 0 10px 40px rgba(0,0,0,0.2); }
        .${p}-sub-header { padding: 14px 18px; border-bottom: 1px solid #eee; display: flex; justify-content: space-between; align-items: center; gap: 10px; }
        .${p}-sub-header h3 { margin: 0; font-size: 16px; margin-right: auto; }
        /* Ablegefeld unter der Dateiliste — Ansehen und Hinzufuegen in EINEM Dialog.
           Der Uploader selbst bringt sein CSS mit (FileUploader.js, .file-uploader-*). */
        .${p}-sub-drop { padding: 12px 18px 16px; border-top: 1px solid #eee; }
        .${p}-sub-body { padding: 18px; }
        /* Upload NEBEN der Liste (16.11.2026): bei vielen Stimmen kein Scrollen mehr bis zum Ablegefeld.
           Liste scrollt allein, das Ablegefeld bleibt rechts stehen; schmal → untereinander. */
        .${p}-sub-box.${p}-sub-has-drop { width: 1240px; display: flex; flex-direction: column; overflow: hidden; }
        .${p}-sub-cols { display: flex; min-height: 0; flex: 1 1 auto; }
        .${p}-sub-cols > .${p}-sub-body { flex: 1 1 auto; min-width: 0; overflow-y: auto;
            display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; align-content: start; }
        .${p}-sub-cols > .${p}-sub-body > * { margin-bottom: 0 !important; }
        .${p}-sub-cols > .${p}-sub-body > p { grid-column: 1 / -1; }
        .${p}-sub-cols > .${p}-sub-drop { flex: 0 0 320px; border-top: none; border-left: 1px solid #eee; padding: 18px; overflow-y: auto; }
        @media (max-width: 860px) {
            .${p}-sub-box.${p}-sub-has-drop { overflow-y: auto; display: block; }
            .${p}-sub-cols { display: block; }
            .${p}-sub-cols > .${p}-sub-body { grid-template-columns: minmax(0, 1fr); }
            .${p}-sub-cols > .${p}-sub-drop { border-left: none; border-top: 1px solid #eee; }
        }
        .${p}-att-row { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; padding: 10px; background: #f5f5f5; border-radius: 6px; margin-bottom: 8px; }
        .${p}-att-row .type { font-size: 10px; font-weight: 600; color: #666; text-transform: uppercase; min-width: 60px; }
        .${p}-att-row a { flex: 1; color: ${accentColor}; text-decoration: none; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
        .${p}-att-row .pdf-view-btn, .${p}-att-row .pdf-edit-btn { padding: 4px 8px; background: #e8eaf6; border: 1px solid #c5cae9; border-radius: 4px; cursor: pointer; font-size: 12px; flex-shrink: 0; }
        .${p}-att-row .pdf-view-btn:hover, .${p}-att-row .pdf-edit-btn:hover { background: #c5cae9; }
        .${p}-att-row .audio-toggle-btn { padding: 4px 8px; background: ${accentColor}15; border: 1px solid ${accentColor}55; border-radius: 4px; cursor: pointer; font-size: 12px; flex-shrink: 0; }
        .${p}-att-row .audio-toggle-btn:hover { background: ${accentColor}30; }
        .${p}-att-row .audio-player-wrap { width: 100%; }
        .${p}-att-row .audio-player-wrap audio { display: block; }
        .${p}-att-row .del-btn { padding: 4px 8px; background: #ffebee; border: 1px solid #ffcdd2; border-radius: 4px; color: #c62828; cursor: pointer; font-size: 12px; flex-shrink: 0; }
        .${p}-refrain-wrapper { position: relative; display: flex; align-items: center; gap: 6px; }
        .${p}-refrain-search { flex: 1; width: 100%; padding: 10px 12px; border: 1px solid #ddd; border-radius: 6px; font-size: 14px; background: #fff; }
        .${p}-refrain-search:focus { outline: none; border-color: ${accentColor}; box-shadow: 0 0 0 3px ${accentColor}22; }
        .${p}-refrain-eye { width: 42px; height: 42px; border: 1px solid #ddd; border-radius: 6px; background: #fff; cursor: pointer; font-size: 16px; display: flex; align-items: center; justify-content: center; transition: all 0.15s; flex-shrink: 0; }
        .${p}-refrain-eye:hover { background: ${accentColor}15; border-color: ${accentColor}; }
        /* position:fixed → schwebt über dem Modal (nicht vom Modal-Overflow geclippt); Koordinaten setzt das Behavior per JS. */
        .${p}-refrain-dropdown { position: fixed; max-height: 250px; overflow-y: auto; background: #fff; border: 1px solid #ddd; border-radius: 6px; z-index: 10001; display: none; box-shadow: 0 12px 32px rgba(0,0,0,0.22); }
        .${p}-refrain-dropdown.open { display: block; }
        .${p}-refrain-option { padding: 10px 12px; cursor: pointer; font-size: 14px; border-bottom: 1px solid #f0f0f0; transition: background 0.1s; }
        .${p}-refrain-option:last-child { border-bottom: none; }
        .${p}-refrain-option:hover, .${p}-refrain-option.highlighted { background: ${accentColor}15; }
        .${p}-refrain-option.selected { background: ${accentColor}22; font-weight: 500; }
        .${p}-refrain-preview { position: fixed; width: 320px; background: #fff; border: 1px solid #ddd; border-radius: 8px; box-shadow: 0 12px 32px rgba(0,0,0,0.22); padding: 12px; display: none; z-index: 10002; }
        .${p}-refrain-preview.visible { display: block; }
        .${p}-refrain-preview-title { font-size: 15px; font-weight: 600; color: #333; margin-bottom: 8px; }
        .${p}-refrain-preview-info { font-size: 12px; color: #666; margin-bottom: 4px; }
        .${p}-refrain-preview-info strong { color: #444; }
        .${p}-refrain-preview-pdf { margin-top: 10px; width: 100%; height: 200px; border: 1px solid #eee; border-radius: 4px; background: #f9f9f9; overflow: hidden; position: relative; pointer-events: none; }
        .${p}-refrain-preview-pdf iframe { width: 100%; height: calc(100% + 80px); border: none; margin-top: -55px; pointer-events: none; }
        .${p}-refrain-preview-nopdf { margin-top: 10px; padding: 20px; text-align: center; color: #999; font-size: 12px; background: #f5f5f5; border-radius: 4px; }
        @media (max-width: 900px) { .${p}-refrain-preview { left: 0; top: calc(100% + 8px); width: 100%; } }
        .${p}-verses { background: #fff; border: 1px solid #ddd; border-radius: 6px; overflow: hidden; }
        .${p}-verses .ql-toolbar { border: none; border-bottom: 1px solid #eee; background: #fafafa; }
        .${p}-verses .ql-container { border: none; font-size: 14px; }
        .${p}-verses .ql-editor { min-height: 120px; padding: 12px; font-family: 'Adobe Caslon Pro', 'Palatino Linotype', 'Book Antiqua', Georgia, serif; font-style: italic; line-height: 1.8; }
        .${name}-detail-modal:not(.edit-mode) .${p}-verses .ql-toolbar { display: none; }
        .${name}-detail-modal:not(.edit-mode) .${p}-verses .ql-editor { min-height: 60px; }
        .${name}-detail-modal:not(.edit-mode) .${p}-verses { border-color: transparent; background: transparent; }

        /* ── Phase 3: Master/Edition ── */
        .${p}-editions { margin-top: 4px; }
        .${p}-editions-head { display: flex; align-items: center; justify-content: space-between; margin-bottom: 8px; font-size: 12px; font-weight: 600; color: #555; text-transform: uppercase; letter-spacing: 0.5px; }
        .${p}-btn-add-edition { padding: 5px 12px; background: ${accentColor}; color: #fff; border: none; border-radius: 6px; font-size: 12px; cursor: pointer; font-weight: 600; }
        .${p}-btn-add-edition:hover { opacity: .85; }
        .${p}-editions-table { width: 100%; min-width: 0; border-collapse: collapse; font-size: 13px; background: #fff; border: 1px solid #e0e0e0; border-radius: 8px; overflow: hidden; }
        .${p}-editions-table th { padding: 7px 10px; background: #f5f7fa; color: #666; font-size: 11px; text-transform: uppercase; letter-spacing: 0.5px; text-align: left; border-bottom: 1px solid #e0e0e0; }
        .${p}-editions-table td { padding: 8px 10px; border-bottom: 1px solid #f0f0f0; color: #333; }
        .${p}-editions-table tr:last-child td { border-bottom: none; }
        .${p}-edition-row:hover td { background: #f7f9fc; }
        .${p}-edition-self td { background: transparent; font-weight: inherit; }
        .${p}-ed-tune { font-size: 12px; color: #555; font-style: italic; }
        .${p}-ed-files { font-size: 12px; }
        .${p}-ed-view-btn { background: #e3f2fd; border: none; border-radius: 5px; padding: 2px 8px; font-size: 12px; cursor: pointer; color: #1565c0; }
        .${p}-ed-view-btn:hover { background: #bbdefb; }
        .${p}-ed-no-files { color: #bbb; }
        .${p}-ed-actions { white-space: nowrap; text-align: right; }
        .${p}-ed-actions button { display: inline-block; }
        .${p}-ed-edit-btn, .${p}-ed-open-btn { background: none; border: none; font-size: 14px; cursor: pointer; opacity: .55; padding: 2px 4px; border-radius: 4px; }
        .${p}-ed-edit-btn:hover { opacity: 1; background: #e8f4fd; }
        .${p}-ed-open-btn:hover { opacity: 1; background: #e8f4fd; }
        .${p}-ed-inp { padding: 4px 6px; border: 1px solid #cdd5e0; border-radius: 5px; font-size: 12px; width: 100%; box-sizing: border-box; }
        .${p}-ed-save-cell { white-space: nowrap; }
        .${p}-ed-save-btn { background: #2196F3; color: #fff; border: none; border-radius: 5px; padding: 4px 10px; font-size: 12px; cursor: pointer; margin-right: 4px; }
        .${p}-ed-cancel-btn { background: #eee; border: none; border-radius: 5px; padding: 4px 8px; font-size: 12px; cursor: pointer; }
        .${p}-edition-edit-row td { background: #f7fbff; padding: 6px 8px; }
        .${p}-editions-empty { padding: 4px 0; }

        /* ── Vollständigkeit / Favorit (ModalArchiveCompletion.js) ── */
        .${name}-detail-modal [hidden] { display: none !important; }
        .${name}-detail-modal .adc-strip { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; padding: 8px 20px; background: var(--color-bg-elevated, #fff); border-bottom: 1px solid var(--hairline, #e5e7eb); }
        .${name}-detail-modal .adc-status { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; min-width: 0; font-size: var(--fs-caption, 12px); }
        .${name}-detail-modal .adc-pill { display: inline-flex; align-items: center; gap: 4px; padding: 2px 10px; border-radius: var(--radius-pill, 9999px); font-weight: 600; white-space: nowrap; }
        .${name}-detail-modal .adc-pill.is-complete { color: var(--green, #16a34a); background: var(--green-bg, #dcfce7); }
        .${name}-detail-modal .adc-pill.is-missing { color: var(--amber-text, #92400e); background: var(--amber-bg, #fef3c7); }
        .${name}-detail-modal .adc-miss { border: 1px solid var(--color-border, #e5e7eb); background: var(--color-bg-card, #fff); color: var(--red, #dc2626); border-radius: var(--radius-pill, 9999px); padding: 1px 9px; font-size: var(--fs-caption, 12px); font-weight: 600; cursor: pointer; }
        .${name}-detail-modal .adc-miss:hover { border-color: var(--red, #dc2626); }
        .${name}-detail-modal .adc-rule-cat { color: var(--color-text-muted, #94a3b8); margin-left: 4px; white-space: nowrap; }
        .${name}-detail-modal .adc-actions { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
        .${name}-detail-modal .adc-toggle { border: 1px solid var(--color-border, #e5e7eb); background: var(--color-bg-card, #fff); color: var(--color-text-secondary, #475569); border-radius: var(--radius-pill, 9999px); padding: 4px 12px; font-size: var(--fs-caption, 12px); font-weight: 600; cursor: pointer; white-space: nowrap; }
        .${name}-detail-modal .adc-toggle:hover { border-color: ${accentColor}; color: ${accentColor}; }
        .${name}-detail-modal .adc-toggle[data-adc="done"][aria-pressed="true"] { background: var(--color-success-bg, #dcfce7); border-color: var(--color-success, #16a34a); color: var(--color-success, #15803d); }
        .${name}-detail-modal .adc-toggle[data-adc="fav"][aria-pressed="true"] { background: var(--amber-bg, #fef3c7); border-color: var(--amber, #f59e0b); color: var(--amber-text, #92400e); }
        .${name}-detail-modal .adc-toggle[data-adc="bad"][aria-pressed="true"] { background: var(--color-error-bg, #fee2e2); border-color: var(--red, #dc2626); color: var(--red, #dc2626); }
        .${name}-detail-modal .adc-required > label::after { content: ' *'; color: var(--red, #dc2626); }
        .${name}-detail-modal:not(.edit-mode) .adc-missing > label { color: var(--red, #dc2626); }
        .${name}-detail-modal.edit-mode .adc-missing input:not([type=hidden]):not([type=checkbox]),
        .${name}-detail-modal.edit-mode .adc-missing select { border-color: var(--red, #dc2626) !important; background: var(--color-error-bg, #fef2f2) !important; }
        .${name}-detail-modal .adc-rule-fields { margin-top: 2px; }
        /* Rechte Spalte: Aufnahme-Vorschlaege + Choir Anthem (ModalArchiveCompletion.js mountWorkExtras) */
        .${name}-detail-modal .adc-extra-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
        .${name}-detail-modal .adc-extra-head > label { margin: 0; }
        .${name}-detail-modal .adc-muted { margin: 6px 0 0; font-size: var(--fs-caption, 12px); color: var(--color-text-muted, #94a3b8); }
        .${name}-detail-modal .adc-yt-results { display: flex; flex-direction: column; gap: 8px; margin-top: 6px; }
        .${name}-detail-modal .adc-yt-item { display: flex; flex-direction: column; gap: 6px; padding: 6px; border: 1px solid var(--color-border, #e5e7eb); border-radius: var(--radius-md, 8px); background: var(--color-bg-card, #fff); }
        .${name}-detail-modal .adc-yt-player { position: relative; display: block; width: 100%; aspect-ratio: 16 / 9; padding: 0; border: none; border-radius: var(--radius-sm, 6px); overflow: hidden; background: #000; cursor: pointer; }
        .${name}-detail-modal .adc-yt-player img { width: 100%; height: 100%; object-fit: cover; display: block; }
        .${name}-detail-modal .adc-yt-player iframe { width: 100%; height: 100%; border: 0; display: block; }
        .${name}-detail-modal .adc-yt-play { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; font-size: 28px; color: #fff; text-shadow: 0 1px 4px rgba(0,0,0,.6); }
        .${name}-detail-modal .adc-yt-player:hover .adc-yt-play { background: rgba(0,0,0,.12); }
        .${name}-detail-modal .adc-yt-meta { display: flex; align-items: center; justify-content: space-between; gap: 8px; min-width: 0; }
        .${name}-detail-modal .adc-yt-title { flex: 1; min-width: 0; font-size: var(--fs-caption, 12px); color: var(--color-text, #1e293b); overflow: hidden; text-overflow: ellipsis; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; }
        .${name}-detail-modal .adc-yt-meta .btn { flex-shrink: 0; white-space: nowrap; }
        .${p}-occ-panel { background: #fff; border: 1px solid #e0e0e0; border-radius: 8px; padding: 12px 14px; }
        .${p}-occ-panel .cmp-occ-head { flex-wrap: wrap; }
        .${p}-occ-panel .cmp-occ-actions { margin-left: auto; }
        /* Kategorie-Auswahl im Kopf (Bearbeiten): nicht auf volle Breite ziehen (globale select-Regel) */
        .${name}-detail-header .cat-badge-select { width: auto; flex: 0 1 auto; max-width: 45%; }
    `;
    document.head.appendChild(style);
}
