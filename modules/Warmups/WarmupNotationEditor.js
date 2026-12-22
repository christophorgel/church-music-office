/**
 * /modules/Warmups/WarmupNotationEditor.js
 * Mini-Noteneditor für Warm-up-Übungen — statt ein Bild hochzuladen, gibt man die
 * Melodie direkt ein: ein Notensystem (Violinschlüssel) + halbe/viertel/achtel Noten
 * und je Note eine Silbe darunter.
 *
 * Datenmodell (JSON, in WarmupExercises.Notation):
 *   { "clef": "treble", "notes": [ { "p": 0, "dur": "q", "lyric": "Mi" }, … ] }
 *   p   = diatonische Position auf dem System, 0 = mittlere Linie (B4), +1 je Schritt aufwärts.
 *   dur = "h" (halbe) | "q" (viertel) | "e" (achtel).
 *
 * API:
 *   createNotationEditor(container, initialData?) → { getData, isEmpty, destroy }
 *   renderNotationSVG(data, { maxNotes }?) → SVG-String (read-only Vorschau)
 */

// ── Geometrie ─────────────────────────────────────────────
// Alles hängt am Zwischenraum SPACE (Abstand Linie↔Linie). So bleiben Köpfe,
// Hälse und der Schlüssel proportional zum System.
const STEP = 8;                 // px pro diatonischem Schritt (halber Zwischenraum)
const SPACE = STEP * 2;         // 16 px = ein Notenzwischenraum
const MID_Y = 92;               // y der mittleren Linie (B4, p=0)
const SVG_H = 176;
const CLEF_X = 6;
const CLEF_SIZE = SPACE * 4;    // SMuFL: 1 em = 4 Zwischenräume → Schlüssel passt zum System  (tunbar)
const CLEF_Y = MID_Y + STEP * 3.4;  // Baseline knapp unter der untersten Linie  (tunbar)
const FIRST_X = 88;             // deutlich Abstand zum Schlüssel
const SPACING = 44;
const MUSIC_FONT = "'Noto Music', serif";
const HEAD_RX = SPACE * 0.62, HEAD_RY = SPACE * 0.5;   // Kopf ~ ein Zwischenraum hoch
const STEM_LEN = SPACE * 3.5;                           // Standard-Halslänge = eine Oktave (3,5 Zwischenräume)
const LINE_W = 1.5;
const ACC_DY = -4;              // Vorzeichen px nach oben schieben  (tunbar: größer = höher)
const MIN_P = -7, MAX_P = 10;
const STAFF_LINES = [-4, -2, 0, 2, 4];   // E4 G4 B4 D5 F5
const LETTERS = ['C', 'D', 'E', 'F', 'G', 'A', 'B'];

const clampP = (p) => Math.max(MIN_P, Math.min(MAX_P, Math.round(p)));
const yForP = (p) => MID_Y - p * STEP;
const pForY = (y) => clampP((MID_Y - y) / STEP);
const xForI = (i) => FIRST_X + i * SPACING;
const widthFor = (n) => Math.max(FIRST_X + Math.max(n, 1) * SPACING + 16, 300);

/** Diatonischer Name für die Tooltip-Anzeige (z.B. p=0 → B4, p=1 → C5). */
function pitchName(p) {
    const idx = 34 + p;                       // 34 = B4
    const oct = Math.floor(idx / 7);
    return LETTERS[((idx % 7) + 7) % 7] + oct;
}

// ── Zeichnen (gemeinsam für Editor + Vorschau) ───────────
function ledgerLines(cx, p) {
    let out = '';
    const half = HEAD_RX + 5;
    if (p >= 6) for (let q = 6; q <= p; q += 2) out += line(cx - half, yForP(q), cx + half, yForP(q));
    if (p <= -6) for (let q = -6; q >= p; q -= 2) out += line(cx - half, yForP(q), cx + half, yForP(q));
    return out;
}
const line = (x1, y1, x2, y2, w = LINE_W) =>
    `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="#1a1a1a" stroke-width="${w}" stroke-linecap="round"/>`;

function noteGlyph(cx, p, dur, selected, acc = '') {
    const y = yForP(p);
    const stemUp = p <= 0;
    let g = '';
    if (selected) g += `<circle cx="${cx}" cy="${y}" r="${HEAD_RX + 4}" style="fill: var(--brand-gold, #CC9500)" opacity="0.18"/>`;
    g += ledgerLines(cx, p);
    // Vorzeichen (♯/♭) vor dem Kopf — Noto-Music-Glyph, nach oben geschoben (ACC_DY = tunbar)
    if (acc) {
        const fa = SPACE * 2.4;
        const glyph = acc === '#' ? '♯' : '♭';
        g += `<text class="wu-acc" data-cy="${y}" x="${cx - HEAD_RX - 6}" y="${y - ACC_DY}" font-size="${fa}" fill="#1a1a1a" `
            + `font-family="${MUSIC_FONT}" text-anchor="middle">${glyph}</text>`;
    }
    // Notenkopf (~ ein Zwischenraum hoch), leicht geneigt
    const filled = dur !== 'h';
    g += `<ellipse cx="${cx}" cy="${y}" rx="${HEAD_RX}" ry="${HEAD_RY}" transform="rotate(-20 ${cx} ${y})" `
        + `fill="${filled ? '#1a1a1a' : 'none'}" stroke="#1a1a1a" stroke-width="${filled ? 1 : 2}"/>`;
    // Hals
    const sx = stemUp ? cx + HEAD_RX * 0.92 : cx - HEAD_RX * 0.92;
    const sy0 = stemUp ? y - HEAD_RY * 0.4 : y + HEAD_RY * 0.4;
    const sy1 = stemUp ? y - STEM_LEN : y + STEM_LEN;
    g += line(sx, sy0, sx, sy1, 1.8);
    // Fähnchen (nur Achtel) — skaliert mit dem Zwischenraum
    if (dur === 'e') {
        const fw = SPACE * 0.7, fh = SPACE * 0.95;
        g += stemUp
            ? `<path d="M${sx},${sy1} q${fw},${fh * 0.35} ${fw * 0.85},${fh} q${fw * 0.3},-${fh * 0.55} -${fw * 0.85},-${fh * 0.4} z" fill="#1a1a1a"/>`
            : `<path d="M${sx},${sy1} q${fw},-${fh * 0.35} ${fw * 0.85},-${fh} q${fw * 0.3},${fh * 0.55} -${fw * 0.85},${fh * 0.4} z" fill="#1a1a1a"/>`;
    }
    return g;
}

function staffMarkup(width) {
    let s = '';
    for (const p of STAFF_LINES) s += line(CLEF_X, yForP(p), width - 8, yForP(p));
    // Violinschlüssel — Noto Music, proportional zum System (CLEF_SIZE/CLEF_Y tunbar).
    s += `<text x="${CLEF_X}" y="${CLEF_Y}" font-size="${CLEF_SIZE}" fill="#1a1a1a" `
        + `font-family="${MUSIC_FONT}">\u{1D11E}</text>`;
    return s;
}

/** SVG-Innenmarkup für eine Notenfolge. */
function drawSVGInner(notes, width, selIdx = -1) {
    let s = staffMarkup(width);
    notes.forEach((n, i) => { s += noteGlyph(xForI(i), n.p, n.dur, i === selIdx, n.acc); });
    return s;
}

/**
 * Schiebt die Vorzeichen-Glyphen (♯/♭) exakt mit ihrer gemessenen Box-Mitte auf die
 * Notenkopf-Mitte. Muss laufen, NACHDEM das SVG im sichtbaren DOM steht (getBBox).
 */
export function recenterAccidentals(root) {
    if (!root) return;
    root.querySelectorAll('text.wu-acc').forEach(el => {
        const cy = parseFloat(el.dataset.cy);
        if (Number.isNaN(cy)) return;
        let bb; try { bb = el.getBBox(); } catch { return; }
        if (!bb || !bb.height) return;          // noch nicht sichtbar/gerendert
        const center = bb.y + bb.height / 2;
        el.setAttribute('y', String(cy + (cy - center)));
    });
}

/** Read-only Vorschau (Karte/Anzeige). Liefert SVG-String oder '' wenn leer. */
export function renderNotationSVG(data) {
    const notes = normNotes(data);
    if (!notes.length) return '';
    const width = widthFor(notes.length);
    const lyr = notes.map((n, i) => n.lyric
        ? `<text x="${xForI(i)}" y="${SVG_H - 6}" font-size="12" text-anchor="middle" fill="#334155">${escapeXml(n.lyric)}</text>`
        : '').join('');
    return `<svg class="wu-not-svg" viewBox="0 0 ${width} ${SVG_H}" width="${width}" height="${SVG_H}" xmlns="http://www.w3.org/2000/svg">`
        + drawSVGInner(notes, width) + lyr + `</svg>`;
}

// ── Helpers ──────────────────────────────────────────────
function normNotes(data) {
    let d = data;
    if (typeof d === 'string') { try { d = JSON.parse(d); } catch { return []; } }
    const arr = Array.isArray(d?.notes) ? d.notes : [];
    return arr.map(n => ({
        p: clampP(Number(n.p) || 0),
        dur: (n.dur === 'h' || n.dur === 'e') ? n.dur : 'q',
        acc: (n.acc === '#' || n.acc === 'b') ? n.acc : '',
        lyric: String(n.lyric || ''),
    }));
}
const escapeXml = (s) => String(s).replace(/[<>&"']/g, c => (
    { '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&#39;' }[c]));

// ── Editor ───────────────────────────────────────────────
export function createNotationEditor(container, initialData = null) {
    const notes = normNotes(initialData);
    let dur = 'q';        // aktuelle „Stift"-Dauer
    let sel = -1;         // ausgewählte Note
    let drag = null;      // { i }

    container.classList.add('wu-noteditor');
    container.innerHTML = `
        <div class="wu-not-toolbar">
            <button type="button" class="wu-not-dur" data-dur="h" title="Half note">\u{1D15E}</button>
            <button type="button" class="wu-not-dur is-active" data-dur="q" title="Quarter note">\u{1D15F}</button>
            <button type="button" class="wu-not-dur" data-dur="e" title="Eighth note">\u{1D160}</button>
            <span class="wu-not-sep"></span>
            <button type="button" class="wu-not-acc" data-acc="b" title="Flat (select a note)">♭</button>
            <button type="button" class="wu-not-acc" data-acc="#" title="Sharp (select a note)">♯</button>
            <span class="wu-not-sep"></span>
            <button type="button" class="wu-not-act" data-act="del" title="Delete selected note">🗑 Note</button>
            <button type="button" class="wu-not-act" data-act="clear" title="Clear all">Clear</button>
            <span class="wu-not-hint">Click the staff to add · drag a note up/down · ↑/↓ to nudge</span>
        </div>
        <div class="wu-not-stage">
            <div class="wu-not-svgwrap"></div>
            <div class="wu-not-lyrics"></div>
        </div>`;

    const svgWrap = container.querySelector('.wu-not-svgwrap');
    const lyrRow = container.querySelector('.wu-not-lyrics');

    const setActiveDur = () => container.querySelectorAll('.wu-not-dur').forEach(b =>
        b.classList.toggle('is-active', b.dataset.dur === dur));

    function redrawSVG() {
        const width = widthFor(notes.length);
        svgWrap.innerHTML =
            `<svg class="wu-not-svg" viewBox="0 0 ${width} ${SVG_H}" width="${width}" height="${SVG_H}" xmlns="http://www.w3.org/2000/svg">`
            + drawSVGInner(notes, width, sel) + `</svg>`;
        lyrRow.style.width = width + 'px';
        recenterAccidentals(svgWrap.querySelector('svg'));
    }

    function rebuildLyrics() {
        // Inputs nur bei Struktur-Änderung neu bauen (sonst geht der Tippfokus verloren).
        lyrRow.innerHTML = notes.map((n, i) =>
            `<input class="wu-not-lyric" data-i="${i}" maxlength="12" value="${escapeXml(n.lyric)}" `
            + `style="left:${xForI(i) - SPACING / 2 + 2}px;width:${SPACING - 6}px" placeholder="–">`).join('');
    }

    function full() { redrawSVG(); rebuildLyrics(); }

    function select(i) { sel = i; redrawSVG(); }

    // — Events —
    container.querySelectorAll('.wu-not-dur').forEach(btn => btn.addEventListener('click', () => {
        dur = btn.dataset.dur; setActiveDur();
        if (sel >= 0) { notes[sel].dur = dur; redrawSVG(); }   // wirkt auch auf die Auswahl
    }));
    const hintEl = container.querySelector('.wu-not-hint');
    container.querySelectorAll('.wu-not-acc').forEach(btn => btn.addEventListener('click', () => {
        if (sel < 0) { if (hintEl) hintEl.textContent = 'Select a note first, then ♯/♭'; return; }
        const a = btn.dataset.acc;
        notes[sel].acc = notes[sel].acc === a ? '' : a;   // toggeln (gleiches Vorzeichen → weg)
        redrawSVG();
    }));
    container.querySelector('[data-act="del"]').addEventListener('click', () => {
        if (sel < 0) return;
        notes.splice(sel, 1); sel = -1; full();
    });
    container.querySelector('[data-act="clear"]').addEventListener('click', () => {
        notes.length = 0; sel = -1; full();
    });

    const svgPoint = (e) => {
        const svg = svgWrap.querySelector('svg');
        const r = svg.getBoundingClientRect();
        const scale = svg.viewBox.baseVal.width / r.width;
        return { x: (e.clientX - r.left) * scale, y: (e.clientY - r.top) * scale };
    };
    const hitNote = (x) => {
        for (let i = 0; i < notes.length; i++) if (Math.abs(x - xForI(i)) <= SPACING / 2 - 2) return i;
        return -1;
    };

    svgWrap.addEventListener('pointerdown', (e) => {
        const { x, y } = svgPoint(e);
        const i = hitNote(x);
        if (i >= 0) {
            select(i); drag = { i };
            container.focus();                              // damit ↑/↓ greifen
            svgWrap.setPointerCapture(e.pointerId);
        } else {
            notes.push({ p: pForY(y), dur, acc: '', lyric: '' });   // neue Note ans Ende
            sel = notes.length - 1;
            full();
        }
    });
    svgWrap.addEventListener('pointermove', (e) => {
        if (!drag) return;
        const { y } = svgPoint(e);
        const np = pForY(y);
        if (notes[drag.i] && notes[drag.i].p !== np) { notes[drag.i].p = np; redrawSVG(); }
    });
    const endDrag = () => { drag = null; };
    svgWrap.addEventListener('pointerup', endDrag);
    svgWrap.addEventListener('pointercancel', endDrag);

    // Silben tippen
    lyrRow.addEventListener('input', (e) => {
        const inp = e.target.closest('.wu-not-lyric'); if (!inp) return;
        const i = parseInt(inp.dataset.i, 10);
        if (notes[i]) notes[i].lyric = inp.value;
    });

    // Tastatur: Pitch nudgen / löschen, solange der Fokus nicht in einem Silben-Input ist
    const onKey = (e) => {
        if (sel < 0) return;
        if (document.activeElement?.classList?.contains('wu-not-lyric')) return;   // beim Silben-Tippen nicht
        if (e.key === 'ArrowUp') { notes[sel].p = clampP(notes[sel].p + 1); redrawSVG(); e.preventDefault(); }
        else if (e.key === 'ArrowDown') { notes[sel].p = clampP(notes[sel].p - 1); redrawSVG(); e.preventDefault(); }
        else if (e.key === 'Delete' || e.key === 'Backspace') { notes.splice(sel, 1); sel = -1; full(); e.preventDefault(); }
    };
    container.addEventListener('keydown', onKey);
    container.tabIndex = 0;

    full();
    setActiveDur();

    return {
        getData() {
            if (!notes.length) return null;
            return JSON.stringify({ clef: 'treble', notes: notes.map(n => ({ p: n.p, dur: n.dur, acc: n.acc || '', lyric: n.lyric })) });
        },
        isEmpty() { return notes.length === 0; },
        refresh() { redrawSVG(); },   // nach „Modal sichtbar" aufrufen, damit getBBox die Vorzeichen zentriert
        destroy() { container.removeEventListener('keydown', onKey); container.innerHTML = ''; container.classList.remove('wu-noteditor'); },
    };
}
