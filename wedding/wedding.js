/**
 * /wedding/wedding.js — Wedding Music Portal Wizard (public, standalone).
 * Kein Import aus der Admin-App außer /src/core/parish-time.js (ohne Abhängigkeiten, Tage im Kalender der Pfarrei);
 * die Daten kommen nur von /api/wedding-portal.php.
 */
import { parishToday, parishMonth, isDay, dayOf, daysInMonth, weekdayOf, addDays, firstDayOfMonth, addMonthsToMonth, formatMonth, formatDay } from '/src/core/parish-time.js';

const API = '/api/wedding-portal.php';
const app = document.getElementById('app');

const state = {
    config: null,
    slots: [],          // [{slot,title,help,required,allowOther,options:[{worksId,label,youtube}]}]
    token: null,
    info: { bride: '', groom: '', email: '', phone: '', date: '', time: '' },
    lateFee: false,
    locked: false,
    serviceFound: false,
    agree: false,
    orchestra: false,   // interessiert an weiteren Musikern (Übersicht, seit 25.10.2026 statt eigenem Schritt)
    extraMusicians: '', // welche
    choices: {},        // slot → {worksId} | {other} | {skip:true}
    notes: '',
    step: 0,            // 0 welcome, 1 details, 2 fees, 3.. slots, dann summary
};

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const SLOT_STEP_OFFSET = 3;
const stepCount = () => SLOT_STEP_OFFSET + state.slots.length + 1; // + summary

// ─────────────── API ───────────────

async function api(params, body = null) {
    const opts = body
        ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
        : {};
    const url = body ? API : API + '?' + new URLSearchParams(params).toString();
    const r = await fetch(url, opts);
    let data = null;
    try { data = await r.json(); } catch { /* leerer Body */ }
    if (!r.ok || !data || data.error) throw new Error(data?.error || `Request failed (${r.status})`);
    return data;
}

// ─────────────── Helpers ───────────────

function fmtDateNice(iso) {
    return formatDay(iso, { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' });
}

function fmtTimeNice(hm) {
    let [h, m] = hm.split(':').map(Number);
    const ap = h >= 12 ? 'PM' : 'AM';
    h = h % 12 || 12;
    return `${h}:${String(m).padStart(2, '0')} ${ap}`;
}

/** "MM/DD/YYYY" → "YYYY-MM-DD" | null */
function parseUsDate(v) {
    const m = String(v).trim().match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
    if (!m) return null;
    const [, mo, d, y] = m.map(Number);
    const day = dayOf(y, mo, d);
    return isDay(day) ? day : null;
}

/**
 * Toleranter Zeit-Parser → "HH:MM" | null.
 * Akzeptiert "2", "2pm", "2:30", "230", "1400", "2.30 pm", "14:00" …
 * Ohne AM/PM: 1–7 → PM (übliche Trauungszeiten), 8–11 → AM, 12 → PM.
 */
function parseUsTime(v) {
    const s = String(v).trim().toLowerCase().replace(/\./g, '');
    const m = s.match(/^(\d{1,4})(?::(\d{2}))?\s*(am|pm)?$/);
    if (!m) return null;
    let h, min;
    if (m[2] !== undefined) { h = Number(m[1]); min = Number(m[2]); }
    else if (m[1].length >= 3) { h = Number(m[1].slice(0, -2)); min = Number(m[1].slice(-2)); }
    else { h = Number(m[1]); min = 0; }
    if (min > 59) return null;
    const ap = m[3];
    if (ap) {
        if (h < 1 || h > 12) return null;
        if (h === 12) h = 0;
        if (ap === 'pm') h += 12;
    } else if (h >= 13 && h <= 23) {
        // 24h-Eingabe — so lassen
    } else if (h === 12 || (h >= 1 && h <= 7)) {
        if (h !== 12) h += 12;           // 1–7 → PM, 12 → 12 PM
    } else if (h < 8 || h > 11) {
        return null;                     // 0, 24+ etc.
    }
    return `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
}

// ─────────────── Mini-Kalender (Dropdown am Datumsfeld) ───────────────
let calState = null; // {ym: 'YYYY-MM'} = angezeigter Monat

function attachCalendar(input) {
    const wrap = input.closest('.wp-datewrap');
    const box = wrap.querySelector('.wp-cal');
    // Vergangene Tage nach dem Kalender der Pfarrei sperren, nicht nach der Uhr des Brautpaars
    const today = parishToday();

    function draw() {
        const { ym } = calState;
        const y = Number(ym.slice(0, 4)), m = Number(ym.slice(5, 7));
        const daysIn = daysInMonth(y, m);
        const monthName = formatMonth(ym);
        const sel = parseUsDate(input.value);
        let cells = '';
        for (let i = 0; i < weekdayOf(firstDayOfMonth(ym)); i++) cells += '<span></span>';
        for (let d = 1; d <= daysIn; d++) {
            const iso = dayOf(y, m, d);
            const dis = iso < today;
            cells += `<button type="button" data-day="${d}" ${dis ? 'disabled' : ''}
                class="${sel === iso ? 'sel' : ''}">${d}</button>`;
        }
        box.innerHTML = `<div class="wp-cal-head">
                <button type="button" data-nav="-1" aria-label="Previous month">‹</button>
                <span>${monthName}</span>
                <button type="button" data-nav="1" aria-label="Next month">›</button>
            </div>
            <div class="wp-cal-dow"><span>S</span><span>M</span><span>T</span><span>W</span><span>T</span><span>F</span><span>S</span></div>
            <div class="wp-cal-grid">${cells}</div>`;
        box.querySelectorAll('[data-nav]').forEach(b => b.addEventListener('click', (e) => {
            e.preventDefault();
            calState = { ym: addMonthsToMonth(calState.ym, Number(b.dataset.nav)) };
            draw();
        }));
        box.querySelectorAll('[data-day]').forEach(b => b.addEventListener('click', () => {
            const d = Number(b.dataset.day);
            input.value = `${calState.ym.slice(5, 7)}/${String(d).padStart(2, '0')}/${calState.ym.slice(0, 4)}`;
            box.hidden = true;
        }));
    }

    function open() {
        const sel = parseUsDate(input.value);
        calState = { ym: sel ? sel.slice(0, 7) : parishMonth() };
        draw();
        box.hidden = false;
    }

    input.addEventListener('focus', open);
    input.addEventListener('click', open);
    input.addEventListener('input', () => { if (!box.hidden) draw(); });
    input.addEventListener('blur', () => {
        const iso = parseUsDate(input.value);
        if (iso) input.value = `${iso.slice(5, 7)}/${iso.slice(8, 10)}/${iso.slice(0, 4)}`;
    });

    if (window.__wpCalDoc) document.removeEventListener('pointerdown', window.__wpCalDoc);
    window.__wpCalDoc = (e) => { if (!wrap.contains(e.target)) box.hidden = true; };
    document.addEventListener('pointerdown', window.__wpCalDoc);
}

function ytId(url) {
    const m = String(url || '').match(/(?:youtube\.com\/(?:watch\?v=|embed\/|shorts\/)|youtu\.be\/)([\w-]{11})/);
    return m ? m[1] : null;
}

function paymentDeadline() {
    return formatDay(addDays(state.info.date, -state.config.lateDays), { year: 'numeric', month: 'long', day: 'numeric' });
}

// ─────────────── Rendering ───────────────

function progressHtml() {
    if (state.step < 1) return '';
    const pct = Math.round((state.step / (stepCount() - 1)) * 100);
    return `<div class="wp-progress"><div class="wp-progress-bar" style="width:${pct}%"></div></div>`;
}

function navHtml({ backStep = null, nextLabel = 'Continue', nextDisabled = false } = {}) {
    return `<div class="wp-nav">
        ${backStep !== null ? `<button class="wp-btn wp-btn-ghost" data-back="${backStep}">Back</button>` : '<span></span>'}
        <button class="wp-btn wp-btn-primary" id="wpNext" ${nextDisabled ? 'disabled' : ''}>${esc(nextLabel)}</button>
    </div>`;
}

function render() {
    const s = state.step;
    let html;
    if (s === 0) html = viewWelcome();
    else if (s === 1) html = viewDetails();
    else if (s === 2) html = viewFees();
    else if (s < SLOT_STEP_OFFSET + state.slots.length) html = viewSlot(s - SLOT_STEP_OFFSET);
    else html = viewSummary();

    app.innerHTML = progressHtml() + html;
    app.querySelectorAll('[data-back]').forEach(b =>
        b.addEventListener('click', () => { state.step = Number(b.dataset.back); render(); window.scrollTo(0, 0); }));
    wireStep();
    window.scrollTo(0, 0);
}

function goto(step) { state.step = step; render(); }

// ── Step 0: Welcome ──
function viewWelcome() {
    return `<div class="wp-card">
        <h2>Congratulations on your engagement! 💍</h2>
        <p>Music is an important part of Catholic worship and a beautiful opportunity to include
        in your wedding Mass. This short guide walks you through each moment of your ceremony —
        with listening examples — so you can choose the music together.</p>
        <p>It takes about <b>10 minutes</b>. You can review and change your selections afterwards
        using the link in your confirmation email.</p>
        ${navHtml({ nextLabel: "Let's get started" })}
    </div>`;
}

// ── Step 1: Details ──
function viewDetails() {
    const i = state.info;
    return `<div class="wp-card">
        <h2>Your Wedding</h2>
        <div class="wp-form">
            <label>Wedding date <span class="wp-datewrap">
                <input id="fDate" type="text" inputmode="numeric" placeholder="MM/DD/YYYY" autocomplete="off"
                    value="${esc(i.date ? `${i.date.slice(5, 7)}/${i.date.slice(8, 10)}/${i.date.slice(0, 4)}` : '')}">
                <div class="wp-cal" hidden></div>
            </span></label>
            <label>Ceremony time <input id="fTime" type="text" placeholder="2:00 PM" autocomplete="off"
                value="${esc(i.time ? fmtTimeNice(i.time) : '')}"></label>
            <label>Bride's name <input id="fBride" type="text" autocomplete="name" value="${esc(i.bride)}"></label>
            <label>Groom's name <input id="fGroom" type="text" autocomplete="name" value="${esc(i.groom)}"></label>
            <label>Email <input id="fEmail" type="email" autocomplete="email" value="${esc(i.email)}"></label>
            <label>Phone (optional) <input id="fPhone" type="tel" autocomplete="tel" value="${esc(i.phone)}"></label>
            <input id="fWebsite" type="text" class="wp-hp" tabindex="-1" autocomplete="off" aria-hidden="true">
        </div>
        <p class="wp-error" id="wpErr" hidden></p>
        ${navHtml({ backStep: 0 })}
    </div>`;
}

// ── Step 2: Parish musicians (seit 25.10.2026: Gebühren stecken in der Kirchengebühr, nur noch Late Fee) ──
function directorLink() {
    const dc = state.config.directorContact || {};
    return dc.email ? `<a href="mailto:${esc(dc.email)}">the Director of Music</a>` : 'the Director of Music';
}

function viewFees() {
    const c = state.config;
    return `<div class="wp-card">
        <h2>Parish Musicians</h2>
        ${state.serviceFound ? '<p class="wp-ok">✓ We found your wedding in our calendar.</p>' : ''}
        <p>A <b>parish cantor</b> and a <b>parish organist/pianist</b> are present at every wedding.
        Outside cantors and organists/pianists are not permitted.</p>
        <ul class="wp-fees">
            <li><span>Cantor &amp; organist/pianist<span class="wp-sub">in the church's one-time wedding fee</span></span><b>included</b></li>
            <li><span>Late fee<span class="wp-sub">on top, for cantor and organist/pianist</span></span><b>+ $${c.lateFee} each</b></li>
        </ul>
        ${state.lateFee
            ? `<p class="wp-warn">Since your wedding is less than ${c.lateDays} days away, the late fee of
               $${c.lateFee} per musician applies ($${c.lateFee * 2} in total).</p>`
            : `<p>The late fee applies only if your music is arranged after <b>${esc(paymentDeadline())}</b>
               (${c.lateDays} days before the wedding).</p>`}
        <p class="wp-note">Late fees are paid by check or in cash — handed to the musicians before the
        wedding or dropped off at the parish office.</p>
        <div class="wp-contact">
            <b>Before you plan</b><br>
            To avoid disappointment, please do not plan any music or engage any musicians before contacting
            ${directorLink()}. No secular or recorded music is allowed. As soon as your wedding date is
            scheduled with a priest, visit this music page and get in touch with ${directorLink()}.
        </div>
        <details class="wp-more">
            <summary>Would you like more music?</summary>
            <p>A second cantor (e.g. male and female), a small choir of 4–8 singers, or instruments such as
            flute, trumpet, harp or strings can greatly enhance your liturgy. We gladly recommend excellent
            local musicians who know our liturgy and acoustics — booked directly, without agency fees.</p>
            <p>An outside vocalist is permitted for one song only and must be a trained singer experienced
            in sacred music.</p>
        </details>
        <p class="wp-note">Please note: pre-wedding music is not possible, as our cantors use the
        time before the ceremony to rehearse in the church.</p>
        <label class="wp-agree"><input id="fAgree" type="checkbox" ${state.agree ? 'checked' : ''}>
            I understand these guidelines and the late fee terms.</label>
        <p class="wp-error" id="wpErr" hidden></p>
        ${navHtml({ backStep: 1 })}
    </div>`;
}

// ── Steps 3..: Music slots ──
function viewSlot(idx) {
    const def = state.slots[idx];
    // Schon in einem anderen Slot gewählt (Bridal Party → Bride): hier ausblenden, alte Wahl verwerfen
    const taken = def.excludeFrom ? state.choices[def.excludeFrom]?.worksId : undefined;
    const options = def.options.filter(o => taken === undefined || o.worksId !== taken);
    if (taken !== undefined && state.choices[def.slot]?.worksId === taken) delete state.choices[def.slot];
    const choice = state.choices[def.slot] || {};
    const roman = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII'][idx] || '';
    const cards = options.map(o => {
        const sel = choice.worksId === o.worksId ? 'selected' : '';
        const vid = ytId(o.youtube);
        return `<div class="wp-option ${sel}" data-works="${o.worksId}" role="button" tabindex="0">
            <span class="wp-option-label">${esc(o.label)}</span>
            ${vid ? `<button class="wp-play" data-yt="${esc(vid)}" title="Listen" aria-label="Listen">▶</button>` : ''}
            <div class="wp-embed" hidden></div>
        </div>`;
    }).join('');

    const otherSel = choice.other !== undefined ? 'selected' : '';
    const other = def.allowOther
        ? `<div class="wp-option wp-option-other ${otherSel}" data-other role="button" tabindex="0">
             <span class="wp-option-label">Other — tell us your wish</span>
             <input id="fOther" type="text" placeholder="Title, composer…" value="${esc(choice.other || '')}" ${otherSel ? '' : 'hidden'}>
           </div>`
        : '';
    const skip = def.required ? ''
        : def.skipLabel   // z. B. „No presentation of the flowers“ als Häkchen statt „Skip“
            ? `<label class="wp-agree wp-skip-check"><input id="fSkip" type="checkbox" ${choice.skip ? 'checked' : ''}> ${esc(def.skipLabel)}</label>`
            : `<div class="wp-option wp-option-skip ${choice.skip ? 'selected' : ''}" data-skip role="button" tabindex="0">
             <span class="wp-option-label">Skip — no music for this moment</span></div>`;

    const playHint = options.some(o => ytId(o.youtube))
        ? '<p class="wp-play-hint">Tap ▶ next to a piece to hear a recording.</p>'
        : '';

    return `<div class="wp-card">
        <div class="wp-slot-no">${roman} · ${idx + 1} of ${state.slots.length}</div>
        <h2>${esc(def.title)}${def.required ? '' : ' <span class="wp-optional">(optional)</span>'}</h2>
        <p class="wp-help">${esc(def.help)}</p>${playHint}
        <div class="wp-options">${cards}${other}${def.skipLabel ? '' : skip}</div>${def.skipLabel ? skip : ''}
        <p class="wp-error" id="wpErr" hidden></p>
        ${navHtml({ backStep: SLOT_STEP_OFFSET + idx - 1 })}
    </div>`;
}

// ── Summary ──
function viewSummary() {
    if (state.locked) {
        return `<div class="wp-card"><h2>Selections locked</h2>
            <p>Your wedding is less than ${state.config.lockDays} days away, so changes are no longer
            possible online. Please contact the music director directly.</p>
            ${(() => {
                // Adresse aus Settings → Wedding Portal (wedding_director_contact), als mailto
                const dc = state.config.directorContact || {};
                return dc.email ? `<div class="wp-contact">${dc.name ? `<b>${esc(dc.name)}</b>${dc.title ? ', ' + esc(dc.title) : ''}<br>` : ''}
                    ✉️ <a href="mailto:${esc(dc.email)}">${esc(dc.email)}</a>${dc.phone ? ' · 📞 ' + esc(dc.phone) : ''}</div>` : '';
            })()}</div>`;
    }
    const rows = state.slots.map((def, idx) => {
        const c = state.choices[def.slot] || {};
        let val = c.skip && def.skipLabel ? `<i>${esc(def.skipLabel)}</i>` : '<i>— without —</i>';
        if (c.worksId !== undefined) {
            const o = def.options.find(x => x.worksId === c.worksId);
            val = esc(o ? o.label : '');
        } else if (c.other !== undefined) {
            val = `<i>Wish:</i> ${esc(c.other)}`;
        }
        return `<div class="wp-sum-row"><div>
            <div class="wp-sum-slot">${esc(def.title)}</div><div class="wp-sum-val">${val}</div></div>
            <button class="wp-btn wp-btn-ghost wp-btn-sm" data-back="${SLOT_STEP_OFFSET + idx}">Edit</button>
        </div>`;
    }).join('');

    return `<div class="wp-card">
        <h2>Review &amp; Submit</h2>
        <p><b>${esc(state.info.bride)} &amp; ${esc(state.info.groom)}</b><br>
        ${esc(fmtDateNice(state.info.date))} at ${esc(fmtTimeNice(state.info.time))}<br>
        ${esc(state.info.email)}${state.info.phone ? ' · ' + esc(state.info.phone) : ''}</p>
        <div class="wp-summary">${rows}</div>
        <label class="wp-agree"><input id="fExtra" type="checkbox" ${state.orchestra ? 'checked' : ''}>
            Yes, we're interested in additional musicians.</label>
        <label class="wp-notes-label" id="fExtraWhich" ${state.orchestra ? '' : 'hidden'}>Which?
            <input id="fExtraText" type="text" maxlength="500" value="${esc(state.extraMusicians)}"
                placeholder="e.g. second cantor, small choir, trumpet, strings"></label>
        <label class="wp-notes-label">Anything else we should know? (optional)
            <textarea id="fNotes" rows="3">${esc(state.notes)}</textarea></label>
        <p class="wp-note">Cantor and organist/pianist are included in the church's wedding fee.${state.lateFee
            ? ` Late fee: $${state.config.lateFee} each for cantor and organist/pianist — by check or in cash, to the musicians before the wedding or at the parish office.` : ''}</p>
        <p class="wp-error" id="wpErr" hidden></p>
        ${navHtml({ backStep: stepCount() - 2, nextLabel: 'Submit selections' })}
    </div>`;
}

function viewDone(res) {
    app.innerHTML = `<div class="wp-card wp-done">
        <div class="wp-done-icon">✓</div>
        <h2>Thank you!</h2>
        <p>Your music selections have been sent to our music director. A confirmation email is on
        its way to <b>${esc(state.info.email)}</b> — it includes a link to review or change your
        selections until ${state.config.lockDays} days before your wedding.</p>
        ${(() => {
            const dc = state.config.directorContact || {};
            return dc.name ? `<p class="wp-note">Questions? Contact ${esc(dc.name)}${dc.title ? ', ' + esc(dc.title) : ''}
                ${dc.email ? ` · <a href="mailto:${esc(dc.email)}">${esc(dc.email)}</a>` : ''}${dc.phone ? ' · ' + esc(dc.phone) : ''}</p>` : '';
        })()}
        <p>We look forward to celebrating with you! 💍</p>
    </div>`;
}

// ─────────────── Step wiring ───────────────

function showErr(msg) {
    const el = document.getElementById('wpErr');
    if (el) { el.textContent = msg; el.hidden = false; }
}

function wireStep() {
    const next = document.getElementById('wpNext');
    const s = state.step;

    // Übersicht: Feld „welche Musiker?“ nur bei Häkchen
    const fExtra = document.getElementById('fExtra');
    if (fExtra) fExtra.addEventListener('change', () => {
        state.orchestra = fExtra.checked;
        const box = document.getElementById('fExtraWhich');
        box.hidden = !fExtra.checked;
        if (fExtra.checked) box.querySelector('input').focus();
    });

    // Details-Schritt: Kalender-Dropdown + Zeit-Autoformat
    if (s === 1) {
        attachCalendar(document.getElementById('fDate'));
        const fTime = document.getElementById('fTime');
        fTime.addEventListener('blur', () => {
            const t = parseUsTime(fTime.value);
            if (t) fTime.value = fmtTimeNice(t);
        });
    }

    if (s >= SLOT_STEP_OFFSET && s < SLOT_STEP_OFFSET + state.slots.length) {
        const def = state.slots[s - SLOT_STEP_OFFSET];
        const pick = (el) => {
            if (el.hasAttribute('data-skip')) state.choices[def.slot] = { skip: true };
            else if (el.hasAttribute('data-other')) {
                const cur = state.choices[def.slot] || {};
                state.choices[def.slot] = { other: cur.other || '' };
            } else state.choices[def.slot] = { worksId: Number(el.dataset.works) };
            render();
            if (state.choices[def.slot].other !== undefined) document.getElementById('fOther')?.focus();
        };
        app.querySelectorAll('.wp-option').forEach(el => {
            el.addEventListener('click', (e) => {
                if (e.target.closest('.wp-play') || e.target.id === 'fOther') return;
                pick(el);
            });
            el.addEventListener('keydown', (e) => {
                if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(el); }
            });
        });
        document.getElementById('fOther')?.addEventListener('input', (e) => {
            state.choices[def.slot] = { other: e.target.value };
        });
        document.getElementById('fSkip')?.addEventListener('change', (e) => {
            if (e.target.checked) state.choices[def.slot] = { skip: true };
            else delete state.choices[def.slot];
            render();
        });
        // YouTube: erst auf ▶ laden (nocookie), immer nur ein offenes Embed
        app.querySelectorAll('.wp-play').forEach(btn => btn.addEventListener('click', (e) => {
            e.stopPropagation();
            const box = btn.closest('.wp-option').querySelector('.wp-embed');
            const wasOpen = !box.hidden;
            app.querySelectorAll('.wp-embed').forEach(b => { b.hidden = true; b.innerHTML = ''; });
            if (!wasOpen) {
                box.innerHTML = `<iframe src="https://www.youtube.com/embed/${btn.dataset.yt}?autoplay=1&playsinline=1&rel=0"
                    allow="autoplay; encrypted-media" allowfullscreen loading="lazy"></iframe>`;
                box.hidden = false;
            }
        }));
    }

    if (!next) return;
    next.addEventListener('click', async () => {
        try {
            if (s === 0) { goto(1); return; }

            if (s === 1) {
                const date = parseUsDate(document.getElementById('fDate').value);
                const time = parseUsTime(document.getElementById('fTime').value);
                const bride = document.getElementById('fBride').value.trim();
                const groom = document.getElementById('fGroom').value.trim();
                const email = document.getElementById('fEmail').value.trim();
                const phone = document.getElementById('fPhone').value.trim();
                if (!date) return showErr('Please enter the wedding date as MM/DD/YYYY.');
                if (!time) return showErr('Please enter the ceremony time, e.g. 2:00 PM.');
                if (!bride || !groom) return showErr('Please enter both names.');
                if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return showErr('Please enter a valid email address.');
                next.disabled = true;
                const res = await api(null, {
                    action: 'start', date, time, bride, groom, email, phone,
                    website: document.getElementById('fWebsite').value,
                });
                Object.assign(state.info, { date, time, bride, groom, email, phone });
                if (res.resumed && !res.token) {
                    // A form for this email and date exists: the server mailed a fresh link, nothing is shown here.
                    next.disabled = false;
                    showErr(`A music form for this wedding already exists. We have emailed a link to continue to ${email} — please check your inbox (and spam folder).`);
                    return;
                }
                state.token = res.token;
                state.lateFee = res.lateFee;
                state.locked = res.locked;
                state.serviceFound = res.serviceFound;
                if (state.locked) { state.step = stepCount() - 1; render(); return; }
                goto(2);
                return;
            }

            if (s === 2) {
                state.agree = document.getElementById('fAgree').checked;
                if (!state.agree) return showErr('Please confirm that you understand the guidelines and the late fee terms.');
                goto(SLOT_STEP_OFFSET);
                return;
            }

            if (s < SLOT_STEP_OFFSET + state.slots.length) {
                const def = state.slots[s - SLOT_STEP_OFFSET];
                const c = state.choices[def.slot];
                const hasPick = c && (c.worksId !== undefined || (c.other || '').trim() !== '' || c.skip);
                if (!hasPick) {
                    return showErr(def.required
                        ? 'Please select one of the options.'
                        : (def.skipLabel ? `Please select an option or tick "${def.skipLabel}".` : 'Please select an option or choose "Skip".'));
                }
                if (c.other !== undefined) c.other = c.other.trim();
                goto(s + 1);
                return;
            }

            // Summary → Submit
            state.notes = document.getElementById('fNotes').value.trim();
            state.orchestra = document.getElementById('fExtra').checked;
            state.extraMusicians = state.orchestra ? document.getElementById('fExtraText').value.trim() : '';
            const choices = {};
            for (const def of state.slots) {
                const c = state.choices[def.slot];
                if (!c || c.skip) continue;
                choices[def.slot] = c.worksId !== undefined ? { worksId: c.worksId } : { other: c.other };
            }
            next.disabled = true;
            next.textContent = 'Submitting…';
            const res = await api(null, {
                action: 'submit', token: state.token, choices,
                orchestra: state.orchestra, extraMusicians: state.extraMusicians, notes: state.notes,
            });
            viewDone(res);
        } catch (err) {
            next.disabled = false;
            showErr(err.message || 'Something went wrong. Please try again.');
        }
    });
}

// ─────────────── Init (inkl. Resume via ?token=) ───────────────

async function init() {
    try {
        const boot = await api({ action: 'bootstrap' });
        state.config = boot.config;
        state.slots = boot.slots;
        // Vorauswahl je Slot (z. B. Offertory → Organ Solo); beim Fortsetzen überschreibt die gespeicherte Wahl
        for (const def of state.slots) {
            if (def.defaultWorksId !== undefined && def.options.some(o => o.worksId === def.defaultWorksId)) {
                state.choices[def.slot] = { worksId: def.defaultWorksId };
            }
        }

        const token = new URLSearchParams(location.search).get('token');
        if (token && /^[a-f0-9]{32}$/.test(token)) {
            try {
                const r = await api({ action: 'resume', token });
                state.token = token;
                state.lateFee = r.lateFee;
                state.locked = r.locked;
                Object.assign(state.info, {
                    bride: r.request.bride, groom: r.request.groom, email: r.request.email,
                    phone: r.request.phone || '', date: r.request.date, time: r.request.time,
                });
                state.orchestra = !!r.request.orchestra;
                state.extraMusicians = r.request.extraMusicians || '';
                state.notes = r.request.notes || '';
                state.agree = true;
                for (const [slot, c] of Object.entries(r.choices)) {
                    // Inzwischen entfernte Stücke bzw. „Other“ (Slot ohne allowOther) verwerfen → dort neu wählen
                    const def = state.slots.find(d => d.slot === slot);
                    if (!def) continue;
                    if (c.worksId !== null ? !def.options.some(o => o.worksId === c.worksId) : !def.allowOther) { delete state.choices[slot]; continue; }
                    state.choices[slot] = c.worksId !== null ? { worksId: c.worksId } : { other: c.other || '' };
                }
                for (const def of state.slots) {
                    if (!def.required && !state.choices[def.slot]) state.choices[def.slot] = { skip: true };
                }
                state.step = stepCount() - 1; // direkt zur Summary (zeigt bei locked den Sperr-Hinweis)
            } catch (err) {
                // Dienst in der App gelöscht → Request ist tot: Hinweis statt Neustart.
                if (String(err?.message || '').includes('no longer scheduled')) {
                    app.innerHTML = `<div class="wp-card"><h2>Wedding not scheduled</h2>
                        <p>${esc(err.message)}</p></div>`;
                    return;
                }
                state.step = 0; // Token ungültig → normal starten
            }
        }
        render();
    } catch (err) {
        app.innerHTML = `<div class="wp-card"><h2>Temporarily unavailable</h2>
            <p>The wedding music portal could not be loaded. Please try again later or contact the parish office.</p></div>`;
    }
}

init();
