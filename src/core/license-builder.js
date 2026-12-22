/**
 * src/core/license-builder.js — Lizenz wählen, Copyright-Zeile nach Vorschrift zusammensetzen (OLQA, 06.10.2026).
 *
 * Lizenz (OneLicense, CCLI, Public domain, Other, No license needed) + Rechteinhaber aus dem Feld
 * Publisher (Works.Publisher) + Text von / Musik von / Jahr → Zeile in der vorgeschriebenen Form.
 * Sie bleibt von Hand änderbar (dann wird sie nicht mehr überschrieben, bis man etwas umstellt):
 *   OneLicense (eine Form für alle Verlage, onelicense.net/faqs):
 *     „Words & Music: Name, © 1987 Verlag."  bzw.  „Words: A, © 1988 X; Music: B." (© nur mit Jahr)
 *     Ist der ©-Inhaber nicht der Verlag: „Words & Music: Gregory Norbet, © 1994 Gregory Norbet. Published by OCP."
 *     „All rights reserved. Reprinted under ONELICENSE.NET #…" steht einmal am Ende (Übersicht, Seite 2).
 *   CCLI: „“Titel” words and music by Name © 2000 Verlag." (+ „CCLI License #…" am Ende)
 *   Other (Eigenverlag, z. B. Maestro Music Press, Spiritus Editions):
 *     „Spiritus Editions" ⏎ „“Psalm 23-I shall live in the house of the Lord” by Julian Revie © 2026"
 *   Public domain: „Words: A; Music: B. Public domain."
 * Rechteinhaber in der Zeile = Feld „© holder" je Teil, sonst Publisher. Ist der leer, füllt ihn der auf dem Blatt
 * gelesene Rechteinhaber vor.
 * Seit 08.10.2026: nur noch EIN Feld, die Copyright-Zeile (Nutzer: „ich brauche doch eigentlich nur die Copyright line",
 * „wir brauchen da noch kein extra Feld"). Fügt man dort den Vermerk vom Blatt/aus OneLicense ein („© 1994, Gregory
 * Norbet. Published by OCP. All rights reserved."), liest api/license-parse.php (KI) Text von/Musik von/Jahre/
 * Rechteinhaber/Verlag und die Lizenzart und schreibt die Zeile in die vorgeschriebene Form um (hellblau, bis man sie
 * ändert). Die Einzelfelder leben nur im Zustand (parseCredit/buildLine); „Rewrite with AI" im Hinweis tut dasselbe für
 * Text, der schon drinsteht (z. B. die Abschrift vom Blatt beim Upload).
 * Benutzt von: work-form.js (Upload; Publisher-Feld gibt es dort schon), ModalLayoutRenderer.js
 * (Archiv-Fenster) und license-ready.js (Nachtrags-Liste) — dort zeigt der Baustein das Publisher-Feld selbst.
 */

import { compactCredit } from './license-info.js';

const escapeHtml = (v) => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/** Works.LicenseSource — dieselben Werte wie license-report.js (LICENSE_SOURCES). */
const LICENSES = [
    { value: 'onelicense',    label: 'OneLicense' },
    { value: 'ccli',          label: 'CCLI' },
    { value: 'public-domain', label: 'Public domain' },
    { value: 'other',         label: 'Other (own permission)' },
    { value: 'not-required',  label: 'No license needed' },
];

/** Derselbe Rechteinhaber? („OCP" = „OCP.", „GIA Publications, Inc." = „GIA Publications") */
export function sameHolder(a, b) {
    const n = s => String(s || '').toLowerCase().replace(/\b(publications?|publishing|company|co|inc|ltd|press|the)\b/g, '').replace(/[^a-z0-9]+/g, '');
    const x = n(a), y = n(b);
    return !!x && !!y && (x === y || x.includes(y) || y.includes(x));
}

/** Best effort aus einer gelesenen Angabe: Text von, Musik von, Jahre, Rechteinhaber (je Teil), Verlag. */
export function parseCredit(credit = '') {
    const lines = String(credit).split(/\n|;\s*(?=(?:Text|Words|Tune|Music|Setting)\b)/i).map(l => l.trim()).filter(Boolean);
    const out = { words: '', music: '', wordsYear: '', musicYear: '', wordsHolder: '', musicHolder: '', holder: '', publisher: '' };
    const nameOf = l => l.replace(/^(Text|Words|Tune|Music|Setting|Words and Music|Words & Music)\s*:\s*/i, '')
        .replace(/^[A-Z][A-Z .'-]+,\s*[\d .]+(?:D|with [a-z]+)?;\s*/, '')     // „HYFRYDOL, 8 7 8 7 D;" (Melodiename + Versmaß)
        .split(/,\s*(?:b\.|d\.|c\.|\d{4}|©)|\s*©/)[0].trim();
    for (const l of lines) {
        const year = (/(?:©|\(c\))\s*(\d{4}(?:\s*[,–-]\s*\d{4})*)/i.exec(l) || [])[1] || '';
        const holder = ((/(?:©|\(c\))\s*(?:\d{4}(?:\s*[,–-]\s*\d{4})*,?\s*)?(?:by\s+)?([^.;\n]+)/i.exec(l) || [])[1] || '')
            .trim().replace(/\s*All rights reserved\.?$/i, '').replace(/^published by\s+/i, '');
        const publ = (/Published by\s+([^.;\n]+)/i.exec(l) || [])[1] || '';
        if (publ && !out.publisher) out.publisher = publ.trim();
        if (/^(Text|Words)\b/i.test(l) && !/^Words (and|&) Music/i.test(l)) { out.words = nameOf(l); out.wordsYear = year; out.wordsHolder = holder; }
        else if (/^(Tune|Music|Setting)\b/i.test(l)) { out.music = nameOf(l); out.musicYear = year; out.musicHolder = holder; }
        else if (/^Words (and|&) Music/i.test(l)) { out.words = out.music = nameOf(l); out.wordsYear = out.musicYear = year; out.wordsHolder = out.musicHolder = holder; }
        if (holder && !out.holder) out.holder = holder;
        if (!out.wordsYear && !out.musicYear && year) out.musicYear = year;
    }
    return out;
}

/**
 * Zeile in der vorgeschriebenen Form.
 * f = { title, words, music, wordsYear, musicYear, wordsHolder, musicHolder, holder, publisher }
 * ©-Inhaber je Teil = wordsHolder/musicHolder, sonst holder, sonst publisher. Ist der Verlag nicht selbst
 * ©-Inhaber, steht „Published by …" einmal am Ende.
 */
export function buildLine(source, f = {}) {
    const pub = String(f.publisher || '').trim().replace(/\.+$/, '');
    const hold = (String(f.holder || '').trim() || pub).replace(/\.+$/, '');
    const wh = (String(f.wordsHolder || '').trim() || hold).replace(/\.+$/, '');
    const mh = (String(f.musicHolder || '').trim() || hold).replace(/\.+$/, '');
    const t = String(f.title || '').trim();
    const w = String(f.words || '').trim(), m = String(f.music || '').trim();
    const wy = String(f.wordsYear || '').trim(), my = String(f.musicYear || '').trim();
    const c = (y, h) => `©${y ? ' ' + y : ''}${h ? ' ' + h : ''}`;
    if (!source || source === 'not-required') return '';
    if (source === 'public-domain') {
        const parts = [w && `Words: ${w}`, m && `Music: ${m}`].filter(Boolean);
        return parts.length ? `${parts.join('; ')}. Public domain.` : 'Public domain.';
    }
    // Eigene Erlaubnis (Eigenverlag wie Maestro Music Press, Spiritus Editions) — so vom Nutzer vorgegeben:
    //   „Spiritus Editions" ⏎ „“Psalm 23-I shall live in the house of the Lord” by Julian Revie © 2026"
    if (source === 'other') {
        const who = m || w;
        const quote = `“${t}”${who ? ` by ${who}` : ''}${my || wy ? ` © ${my || wy}` : ''}`;
        return pub ? `${pub}\n${quote}` : (hold ? `${hold}\n${quote}` : quote);
    }
    // Verlag einmal am Ende, wenn er in keinem © der Zeile steht („© 1994 Gregory Norbet. Published by OCP.")
    const used = [wy || (!w && !m) ? wh : '', my || (!w && !m) ? mh : '', !w && !m ? hold : ''].filter(Boolean);
    const publ = pub && used.length && !used.some(h => sameHolder(h, pub)) ? ` Published by ${pub}.` : '';
    if (source === 'ccli') {
        const by = w && m && w !== m ? `words by ${w}, music by ${m}` : `words and music by ${w || m}`;
        return `“${t}” ${by} ${c(my || wy, my ? mh : wh)}.`.replace(/\s+/g, ' ') + publ;
    }
    // OneLicense — ein © mit Jahr nur dort, wo ein Jahr steht. Steht nirgends ein Jahr (gemeinfreies Lied aus
    // einem OneLicense-Gesangbuch, z. B. Gather), kommt ein © vor die ganze Zeile — sie wird so im Worship Aid
    // gedruckt wie bisher (Nutzer 12.11.2026: „wenn es OneLicense ist immer ein © davor setzen").
    const ol = (l) => (l && !l.includes('©') ? `© ${l}` : l);
    if (w && m && w !== m) {
        const part = (label, name, y, h) => `${label}: ${name}${y ? `, ${c(y, h)}` : ''}`;
        return ol(`${part('Words', w, wy, wh)}; ${part('Music', m, my, mh)}.` + publ);
    }
    if (w && m) return ol(`Words & Music: ${w}${my || wy ? `, ${c(my || wy, my ? mh : wh)}` : ''}.` + publ);
    if (m) return ol(`Music: ${m}${my || wy ? `, ${c(my || wy, my ? mh : wh)}` : ''}.` + publ);
    if (w) return ol(`Words: ${w}${wy || my ? `, ${c(wy || my, wy ? wh : mh)}` : ''}.` + publ);
    return hold || my || wy ? `${c(my || wy, hold)}.` + publ : '';
}

/**
 * Baustein ins DOM setzen.
 * o = { mount, source, credit, publisher, title, composerName, suggested, showPublisher, hideLineFor, onChange }
 *   showPublisher: eigenes Publisher-Feld zeigen (wo das Formular keins hat)
 *   hideLineFor: Lizenzarten, bei denen Zeile, Hinweis und Vorschau ausgeblendet sind (Standard ['not-required'];
 *     Chor-Werkfenster auch 'public-domain' — Chormusik wird nie abgedruckt, Nutzerwunsch 10.10.2026)
 *   suggested: Werte stammen von der KI → hellblau, bis man etwas ändert
 *   onChange(f): f = { LicenseSource, CopyrightText, Publisher, fromNotice? } — fromNotice: aus dem eingefügten
 *   ©-Vermerk gelesen (dann darf der Verlag ein gefülltes Publisher-Feld ersetzen)
 * Liefert { el, get() → { LicenseSource, CopyrightText, Publisher }, setPublisher(p), fillNotice(text) }.
 *   fillNotice: ©-Vermerk von außen einsetzen (z. B. aus der PDF gelesen, api/license-credits.php) — wie Einfügen.
 */
export function mountLicenseBuilder(o) {
    const parsed = parseCredit(o.credit || '');
    if (!parsed.music && o.composerName) parsed.music = o.composerName;
    const publisher = String(o.publisher || '') || parsed.publisher || parsed.holder;   // leerer Publisher → vom Blatt gelesen
    const state = {
        source: String(o.source || ''),
        publisher,
        words: parsed.words, music: parsed.music, wordsYear: parsed.wordsYear, musicYear: parsed.musicYear,
        // ©-Inhaber je Teil nur zeigen, wenn er nicht der Verlag ist (leer = Publisher)
        wordsHolder: sameHolder(parsed.wordsHolder, publisher) ? '' : parsed.wordsHolder,
        musicHolder: sameHolder(parsed.musicHolder, publisher) ? '' : parsed.musicHolder,
        line: String(o.credit || ''),
        manual: !!String(o.credit || '').trim(),   // vorhandene Zeile nicht überschreiben, bis man etwas umstellt
    };
    const el = document.createElement('div');
    el.className = 'lb' + (o.suggested ? ' lb-sugg' : '');
    el.innerHTML = `
        <style>
            .lb { display: grid; gap: 6px; }
            .lb select, .lb input, .lb textarea { width: 100%; box-sizing: border-box; font: inherit; font-size: 13px; padding: 6px 8px; border: 1px solid #d1d5db; border-radius: 6px; background: #fff; }
            .lb textarea { min-height: 64px; resize: vertical; }
            .lb-hint { font-size: 11px; color: #6b7280; }
            .lb-hint a { color: #2563eb; text-decoration: none; margin-left: 6px; white-space: nowrap; }
            .lb-hint a:hover { text-decoration: underline; }
            .lb textarea.lb-busy { opacity: .6; cursor: progress; }
            .lb-lab { font-size: 11px; color: #6b7280; margin: 2px 0 -3px; }
            .lb-prev { font-size: 12px; color: #065f46; }
            .lb-prev.lb-none { color: #b45309; }
            .lb [hidden] { display: none !important; }
            .lb.lb-sugg select, .lb.lb-sugg textarea, .lb.lb-sugg [data-lb="publisher"] { background: #e8f1ff; border-color: #93b4e8; }   /* KI-Vorschlag, wie .is-suggested */
        </style>
        <select data-lb="source" aria-label="License">
            <option value="">Unknown</option>
            ${LICENSES.map(x => `<option value="${x.value}"${x.value === state.source ? ' selected' : ''}>${escapeHtml(x.label)}</option>`).join('')}
        </select>
        ${o.showPublisher ? `<div class="lb-lab">Publisher (rights holder)</div>
        <input data-lb="publisher" placeholder="e.g. OCP" value="${escapeHtml(state.publisher)}">` : ''}
        <textarea data-lb="line" rows="3" placeholder="Copyright line — paste the © notice from the sheet here, e.g. “© 1994, Gregory Norbet. Published by OCP.”" title="Paste the notice as printed — it is rewritten into the required form; or write the line yourself">${escapeHtml(state.line)}</textarea>
        <div class="lb-hint" data-lb="hint"></div>
        <div class="lb-prev" data-lb="prev"></div>`;
    o.mount.appendChild(el);
    const q = k => el.querySelector(`[data-lb="${k}"]`);
    const FIELDS = ['words', 'wordsYear', 'wordsHolder', 'music', 'musicYear', 'musicHolder'];
    const paint = () => {
        const s = state.source;
        preview();
        const hideLine = (o.hideLineFor || ['not-required']).includes(s);
        q('line').hidden = hideLine;
        hint(!s ? 'Paste the © notice from the sheet into the line — license and line are then set from it. Or choose the license and write the line yourself.'
            : s === 'onelicense' ? '“All rights reserved. Reprinted under ONELICENSE.NET #…” is added once at the end.'
            : s === 'ccli' ? '“CCLI License #…” is added once at the end.'
            : s === 'other' ? 'Own permission: Publisher on the first line, then “Title” by composer © year.' : '');
        q('hint').hidden = hideLine;
        q('prev').hidden = hideLine;
    };
    /** Hinweis + Link „Rewrite with AI", sobald etwas in der Zeile steht. */
    const hint = (text, link = true) => {
        const h = q('hint');
        h.textContent = text;
        if (link && String(q('line').value || '').trim() && state.source !== 'not-required') {
            const a = document.createElement('a');
            a.href = '#'; a.dataset.lb = 'ai'; a.textContent = 'Rewrite with AI';
            a.title = 'Read the line as a © notice and rewrite it into the required form';
            a.addEventListener('click', (e) => { e.preventDefault(); fill(String(q('line').value || '')); });
            h.appendChild(a);
        }
    };
    const rebuild = () => {
        if (state.manual || !state.source) return;
        state.line = buildLine(state.source, { title: o.title, ...state });
        q('line').value = state.line;
    };
    // Eingefügte Angabe (Copy & Paste vom Blatt) wird beim Speichern auf unser Muster gekürzt (compactCredit);
    // ohne © bleibt sie wie eingegeben — sie wird dann nicht gedruckt.
    const stored = () => {
        const raw = String(q('line').value || '').trim();
        return (['onelicense', 'ccli'].includes(state.source) && compactCredit(raw, state.source)) || raw;
    };
    const preview = () => {
        const p = q('prev'), raw = String(q('line').value || '').trim();
        const short = ['onelicense', 'ccli', 'other'].includes(state.source) && raw ? compactCredit(raw, state.source) : '';
        p.hidden = !(raw && ['onelicense', 'ccli', 'other'].includes(state.source));
        p.classList.toggle('lb-none', !short);
        p.textContent = short ? `Bulletin: ${o.title ? o.title + ' – ' : ''}${short}` : 'No © in this line — not printed.';
    };
    const get = () => ({
        LicenseSource: state.source || null,
        CopyrightText: stored() || null,
        Publisher: state.publisher.trim() || null,
    });
    const emit = () => { el.classList.remove('lb-sugg'); o.onChange?.(get()); };

    /** Gelesene Felder übernehmen (KI oder eigener Parser), Zeile neu bauen, hellblau zeigen; nichts erkannt → Text bleibt. */
    const applyNotice = (f, license, viaAi) => {
        const got = FIELDS.some(k => f[k]) || f.publisher;
        if (!got) { paint(); hint('Nothing recognised — the text stays as pasted. Please write the copyright line by hand.'); return; }
        for (const k of FIELDS) if (f[k] != null) state[k] = String(f[k]).trim();
        if (!state.music && !state.words && o.composerName) state.music = o.composerName;
        if (f.publisher) {
            state.publisher = String(f.publisher).trim();
            const p = q('publisher');
            if (p) p.value = state.publisher;
        }
        // ©-Inhaber, der dem Verlag entspricht, bleibt leer (= Publisher)
        for (const k of ['wordsHolder', 'musicHolder']) if (sameHolder(state[k], state.publisher)) state[k] = '';
        if (license) { state.source = license; q('source').value = license; }
        state.manual = false;
        rebuild();
        paint();
        hint(!state.source ? 'Notice read — now choose the license, the line is then written.'
            : viaAi ? 'Rewritten from the notice — please check, then save.' : 'AI not available — read with the simple parser, please check.');
        el.classList.add('lb-sugg');
        o.onChange?.({ ...get(), fromNotice: !!f.publisher });
    };
    let filling = false;
    const fill = async (raw) => {
        const text = String(raw || '').trim();
        if (!text || filling) return;
        filling = true;
        const ta = q('line');
        ta.readOnly = true; ta.classList.add('lb-busy');
        hint('Reading the notice …', false);
        try {
            const res = await fetch('/api/license-parse.php', {
                method: 'POST', credentials: 'same-origin',
                headers: { 'Content-Type': 'application/json' },   // CSRF-Token setzt der globale Fetch-Interceptor
                body: JSON.stringify({ text, title: o.title || '', composerName: o.composerName || '' }),
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok || !data.fields) throw new Error(data.error || `HTTP ${res.status}`);
            applyNotice(data.fields, data.license || '', true);
        } catch (e) {
            console.warn('[license-builder] parse', e);
            applyNotice(parseCredit(text), '', false);
        } finally {
            ta.readOnly = false; ta.classList.remove('lb-busy');
            filling = false;
        }
    };
    // Einfügen in die Zeile = „das ist der Vermerk": ersetzt den Inhalt und wird gleich umgeschrieben
    q('line').addEventListener('paste', (e) => {
        const t = String(e.clipboardData?.getData('text') || '');
        if (!t.trim() || filling) return;
        e.preventDefault();
        q('line').value = t.trim();
        state.line = t.trim(); state.manual = true;
        preview();
        fill(t);
    });

    el.addEventListener('input', (e) => {
        const k = e.target.dataset.lb;
        if (!k || k === 'source') return;
        if (k === 'line') { state.line = e.target.value; state.manual = true; preview(); emit(); return; }
        state[k] = e.target.value;   // Publisher-Feld (showPublisher)
        state.manual = false;
        rebuild();
        paint();
        emit();
    });
    el.addEventListener('change', (e) => {
        if (e.target.dataset.lb !== 'source') return;
        state.source = e.target.value;
        state.manual = false;
        rebuild();
        paint();
        emit();
    });
    paint();
    return {
        el, get,
        /** ©-Vermerk von außen (aus der PDF gelesen): wie Einfügen in die Zeile — wird gleich umgeschrieben. */
        fillNotice(text) {
            const t = String(text || '').trim();
            if (!t) return Promise.resolve();
            q('line').value = t;
            state.line = t; state.manual = true;
            preview();
            return fill(t);
        },
        /** Publisher wurde außerhalb geändert (Upload-Formular) → Zeile neu, sofern nicht von Hand geschrieben. */
        setPublisher(p) {
            if (String(p || '') === state.publisher) return;
            state.publisher = String(p || '');
            rebuild();
            paint();
        },
    };
}
