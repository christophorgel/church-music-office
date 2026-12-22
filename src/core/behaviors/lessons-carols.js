/**
 * src/core/behaviors/lessons-carols.js — Lessons and Carols (layouts/lessons_carols.json, 13.11.2026).
 * Aufbau wie eine Messe: links „Music Selection" zweispaltig (… After Lesson 1–9 …), rechts die Spalte „Lessons"
 * mit der Textstelle jeder Lesung (Lesson{n}Ref).
 * - Sichtbar sind die Lesungen bis zur letzten, in der etwas steht (mindestens die erste), links wie rechts;
 *   „+ Add lesson" blendet die nächste ein (höchstens neun).
 * - Lesungstext (Lesson{n}Text) und Erklärung je Stück (PreludeNote, PostludeNote, VesperResponsoryNote, Lesson{n}MusicNote) werden in
 *   einem Pop-up bearbeitet („📄 Text" an der Textstelle, „✎ Note" am Stück; ✓ = schon Text drin). Die Textfelder
 *   selbst bleiben unsichtbar im Formular; „Done" schreibt hinein, gespeichert wird mit dem Dienst wie jedes Feld.
 *   So verschiebt nichts das Layout (Nutzer 13.11.2026).
 */
import { behaviorRegistry } from '/src/core/behavior-registry.js';
import { escapeHtml as esc } from '/src/core/utils.js';

const MAX = 9;
const STYLE_ID = 'lc-lessons-style';

function ensureStyle() {
    if (document.getElementById(STYLE_ID)) return;
    const st = document.createElement('style');
    st.id = STYLE_ID;
    st.textContent = `
        .dynamic-layout-dialog .lc-hidden { display: none !important; }
        .dynamic-layout-dialog .form-field.lc-store { display: none !important; }
        .dynamic-layout-dialog .lc-labelrow { display: flex; align-items: center; gap: 0; }
        .dynamic-layout-dialog .lc-labelrow > .field-label { margin-bottom: 0; }
        .dynamic-layout-dialog .lc-labelrow { margin-bottom: 6px; }
        .dynamic-layout-dialog .lc-labelrow > .lc-text-btn { flex: 0 0 auto; width: auto; }
        .dynamic-layout-dialog .lc-text-btn { margin-left: 8px; padding: 0 8px; border: 1px solid #c7d2fe; background: #eef2ff;
            color: #3730a3; border-radius: 999px; font-size: 11px; font-weight: 600; text-transform: none; letter-spacing: 0; cursor: pointer; }
        .dynamic-layout-dialog .lc-text-btn.has-text { background: #ecfdf5; border-color: #a7f3d0; color: #047857; }
        .dynamic-layout-dialog .lc-add { margin-top: 4px; padding: 6px 14px; border: 1px dashed #a5b4fc; background: transparent;
            color: #4338ca; border-radius: 8px; font: inherit; font-size: 13px; cursor: pointer; }
        .dynamic-layout-dialog .lc-add:hover { background: #eef2ff; }
        .lc-pop-back { position: fixed; inset: 0; background: rgba(15, 23, 42, .35); z-index: 10050; display: flex;
            align-items: flex-start; justify-content: center; padding: 8vh 16px; }
        .lc-pop { background: #fff; border-radius: 12px; box-shadow: 0 20px 50px rgba(0,0,0,.25); width: 640px; max-width: 100%;
            display: flex; flex-direction: column; max-height: 80vh; }
        .lc-pop-hd { padding: 14px 18px 4px; font-weight: 600; font-size: 15px; color: #1e293b; }
        .lc-pop-sub { padding: 0 18px 10px; font-size: 12px; color: #64748b; }
        .lc-pop textarea { box-sizing: border-box; width: auto; max-width: none; align-self: stretch; margin: 0 18px; min-height: 260px; flex: 1; resize: vertical; font: inherit; font-size: 14px; line-height: 1.5;
            padding: 10px 12px; border: 1px solid #cbd5e1; border-radius: 8px; }
        .lc-pop textarea[readonly] { background: #f8fafc; }
        .lc-pop-ft { display: flex; justify-content: flex-end; gap: 8px; padding: 12px 18px 14px; }
    `;
    document.head.appendChild(st);
}

/** Pop-up mit eigenem Textfeld; „Done" übernimmt den Text in `ta` (das unsichtbare Formularfeld). */
function openEditor({ title, sub, ta, readOnly, onDone }) {
    const back = document.createElement('div');
    back.className = 'lc-pop-back';
    back.innerHTML = `
        <div class="lc-pop" role="dialog" aria-modal="true">
            <div class="lc-pop-hd">${esc(title)}</div>
            ${sub ? `<div class="lc-pop-sub">${esc(sub)}</div>` : ''}
            <textarea ${readOnly ? 'readonly' : ''} placeholder="${esc(ta.placeholder || '')}"></textarea>
            <div class="lc-pop-ft">
                ${readOnly ? '' : '<button type="button" class="btn ghost" data-act="cancel">Cancel</button>'}
                <button type="button" class="btn primary" data-act="done">${readOnly ? 'Close' : 'Done'}</button>
            </div>
        </div>`;
    const box = back.querySelector('textarea');
    box.value = ta.value;
    const close = (take) => {
        if (take && !readOnly && box.value !== ta.value) {
            ta.value = box.value;
            ta.dispatchEvent(new Event('input', { bubbles: true }));
            ta.dispatchEvent(new Event('change', { bubbles: true }));
        }
        back.remove();
        onDone?.();
    };
    back.querySelector('[data-act="done"]').addEventListener('click', () => close(true));
    back.querySelector('[data-act="cancel"]')?.addEventListener('click', () => close(false));
    back.addEventListener('mousedown', (e) => { if (e.target === back) close(true); });
    back.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') { e.stopPropagation(); e.preventDefault(); close(false); }
        if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); close(true); }
    });
    document.body.appendChild(back);
    box.focus();
}

behaviorRegistry['lessons-carols'] = {
    label: 'Lessons and Carols',
    description: 'Shows the lessons up to the last one in use, "+ Add lesson" for the next one; reading text and notes on the pieces in a pop-up.',
    params: {},
    init(ctx) {
        const dlg = ctx.dlg;
        const column = dlg.querySelector('.readings-column');
        if (!column) return;
        ensureStyle();
        const field = (key) => dlg.querySelector(`.form-field[data-field="${key}"]`);
        const val = (key) => String(ctx.getField(ctx.record, key) ?? '').trim();
        const filled = (n) => val(`Lesson${n}Ref`) !== '' || val(`Lesson${n}Text`) !== ''
            || (val(`Lesson${n}Music`) !== '' && Number(val(`Lesson${n}Music`)) !== 0);
        const pieceTitle = (key) => {
            const sel = field(key)?.querySelector('select');
            const opt = sel?.selectedOptions?.[0];
            return opt && sel.value && Number(sel.value) > 0 ? opt.textContent.trim() : '';
        };

        /** Knopf an `labelKey` öffnet das Pop-up für das unsichtbare Textfeld `storeKey`. */
        // Der Knopf steht NEBEN dem <label>, nicht darin: ein Klick/Doppelklick auf die Überschrift würde sonst den
        // Knopf auslösen (Label-Aktivierung) statt wie gewohnt das Stück zu öffnen (Nutzer 13.11.2026).
        const hook = (labelKey, storeKey, icon, popTitle, popSub) => {
            const host = field(labelKey);
            const label = host?.querySelector('.field-label');
            const store = field(storeKey);
            const ta = store?.querySelector('textarea');
            if (!label || !ta) return;
            store.classList.add('lc-store');
            host.querySelectorAll('.lc-text-btn').forEach(x => x.remove());
            // Überschrift + Knopf in eine Zeile (der Knopf als Geschwister des <label>, nicht darin)
            let row = label.parentElement;
            if (!row.classList.contains('lc-labelrow')) {
                row = document.createElement('div');
                row.className = 'lc-labelrow';
                label.replaceWith(row);
                row.appendChild(label);
            }
            const b = document.createElement('button');
            b.type = 'button';
            b.className = 'lc-text-btn';
            const mark = () => { const has = ta.value.trim() !== ''; b.classList.toggle('has-text', has); b.textContent = `${icon}${has ? ' ✓' : ''}`; };
            b.addEventListener('click', (e) => {
                e.preventDefault();
                openEditor({ title: popTitle(), sub: popSub(), ta, readOnly: !!ctx.isViewOnly, onDone: mark });
            });
            mark();
            row.appendChild(b);
        };

        for (let n = 1; n <= MAX; n++) {
            hook(`Lesson${n}Ref`, `Lesson${n}Text`, '📄 Text', () => `Text of lesson ${n}`,
                () => field(`Lesson${n}Ref`)?.querySelector('input')?.value.trim() || '');
            hook(`Lesson${n}Music`, `Lesson${n}MusicNote`, '✎ Note', () => `Note on the piece after lesson ${n}`, () => pieceTitle(`Lesson${n}Music`));
        }
        hook('Prelude', 'PreludeNote', '✎ Note', () => 'Note on the prelude', () => pieceTitle('Prelude'));
        hook('VesperResponsory', 'VesperResponsoryNote', '✎ Note', () => 'Note on the Vesper Responsory', () => pieceTitle('VesperResponsory'));
        hook('Postlude', 'PostludeNote', '✎ Note', () => 'Note on the postlude', () => pieceTitle('Postlude'));

        let shown = 1;
        for (let n = 1; n <= MAX; n++) if (filled(n)) shown = n;
        const showLesson = (n, on) => { for (const part of ['Ref', 'Music']) field(`Lesson${n}${part}`)?.classList.toggle('lc-hidden', !on); };
        for (let n = 1; n <= MAX; n++) showLesson(n, n <= shown);

        column.querySelector('.lc-add')?.remove();
        if (ctx.isViewOnly) return;
        const add = document.createElement('button');
        add.type = 'button';
        add.className = 'lc-add';
        add.textContent = '+ Add lesson';
        add.hidden = shown >= MAX;
        add.addEventListener('click', () => {
            if (shown >= MAX) return;
            showLesson(++shown, true);
            field(`Lesson${shown}Ref`)?.querySelector('input')?.focus();
            add.hidden = shown >= MAX;
        });
        column.appendChild(add);
    },
};
