/**
 * modale/PartsMailModal.js — Musik an die Musiker verschicken (15.12.2026), Server: api/ensemble-parts-mail.php.
 * Links Betreff + Text (Platzhalter {first} {name} {instrument}), rechts die Liste: wer bekommt welche Datei, danach
 * je Zeile ✓ sent / ✗ Fehler. Jeder bekommt eine eigene Mail mit nur seiner Mappe (aus Generate PDFs).
 * Entwurf wird je Dienst im Browser gemerkt.
 */
import { authService } from '/src/core/auth-service.js';
import { notify } from '/src/core/notifications.js';
import { escapeHtml } from '/src/core/utils.js';

const API = '/api/ensemble-parts-mail.php';
const esc = (v) => escapeHtml(v == null ? '' : String(v));
async function post(body) {
    const r = await fetch(API, { method: 'POST', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': authService.getCsrfToken?.() || '' }, body: JSON.stringify(body) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok || d.error) throw new Error(d.error || `HTTP ${r.status}`);
    return d;
}
const mb = (n) => (n / 1048576).toFixed(1) + ' MB';
// „2026-12-15 10:12:00“ (Ortszeit der Gemeinde aus der DB) → „Dec 15, 10:12 AM“ ohne Date-Umrechnung
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const when = (s) => { const m = String(s).match(/^\d{4}-(\d\d)-(\d\d)[ T](\d\d):(\d\d)/); if (!m) return ''; const h = +m[3]; return `${MON[+m[1] - 1]} ${+m[2]}, ${h % 12 || 12}:${m[4]} ${h < 12 ? 'AM' : 'PM'}`; };

/** „Generate PDFs“ des offenen Dienst-Fensters auslösen und abwarten (Knopf ist währenddessen gesperrt). */
async function regenerate() {
    const btn = [...document.querySelectorAll('button[id$="GenScores"]')].find(b => b.offsetParent !== null) || document.querySelector('button[id$="GenScores"]');
    if (!btn) return false;
    btn.click();
    const t0 = Date.now();
    await new Promise(r => setTimeout(r, 400));
    while (btn.disabled && Date.now() - t0 < 15 * 60 * 1000) await new Promise(r => setTimeout(r, 700));
    return !btn.disabled;
}

export async function openPartsMail({ serviceId, force = false }) {
    let d;
    try { d = await post({ action: 'list', serviceId: Number(serviceId) }); } catch (e) { notify.error(e.message); return; }
    // Seit der letzten Erzeugung etwas geändert (Anweisungen, Plätze, Fassungen)? Dann erst neu erzeugen (15.12.2026)
    if (d.stale || force) {
        const ok = await regenerate();
        if (ok) { try { d = await post({ action: 'list', serviceId: Number(serviceId) }); } catch (e) { notify.error(e.message); return; } }
        else notify.warning('Could not regenerate the music first — the list shows the last generated files.');
    }
    const key = `partsMailDraft:${serviceId}`;
    const draft = (() => { try { return JSON.parse(localStorage.getItem(key) || 'null'); } catch { return null; } })();
    const subject0 = draft?.subject ?? `Music for ${d.service.title} — ${d.service.when}`;
    const body0 = draft?.body ?? `Dear {first},\n\nattached is your music ({instrument}) for ${d.service.title}, ${d.service.when}.\n\n\n`;
    const list = d.musicians.map(m => ({ ...m, pick: !!(m.file && m.email && m.status === 'confirmed'), state: '' }));

    const back = document.createElement('div');
    back.style.cssText = 'position:fixed;inset:0;background:rgba(15,23,42,.35);z-index:100000;display:flex;align-items:center;justify-content:center;';
    back.innerHTML = `<div role="dialog" aria-modal="true" style="background:#fff;border-radius:12px;box-shadow:0 20px 50px rgba(0,0,0,.25);width:min(1240px,96vw);height:min(820px,92vh);display:flex;flex-direction:column;font-size:13px;">
        <div style="padding:14px 18px 10px;border-bottom:1px solid #e2e8f0;"><h3 style="margin:0;font-size:17px;">✉ Send music to the musicians</h3>
            <p style="margin:4px 0 0;color:#64748b;font-size:12px;">Everyone gets their own email with only their music${d.from ? ` · from ${esc(d.from)}` : ''}. Placeholders: {first} {name} {instrument}.${d.generatedAt ? ` · Music generated ${esc(d.generatedAt.slice(5, 7) + '/' + d.generatedAt.slice(8, 10) + ' ' + d.generatedAt.slice(11, 16))}` : ''} <button type="button" data-regen style="margin-left:6px;border:1px solid #cbd5e1;background:#fff;border-radius:999px;padding:0 10px;font:inherit;font-size:12px;line-height:20px;cursor:pointer;" title="Generate all music again (Generate PDFs), then reopen this list">⟳ Regenerate now</button></p></div>
        <div style="flex:1;display:flex;min-height:0;">
            <div style="flex:1;min-width:0;padding:12px 18px;display:flex;flex-direction:column;gap:8px;">
                <label style="font-weight:600;font-size:12px;color:#475569;">Subject</label>
                <input data-f="subject" style="font:inherit;font-size:14px;padding:6px 8px;border:1px solid #cbd5e1;border-radius:6px;" maxlength="200" value="${esc(subject0)}">
                <label style="font-weight:600;font-size:12px;color:#475569;">Text</label>
                <textarea data-f="body" style="flex:1;font:inherit;font-size:14px;line-height:1.5;padding:8px;border:1px solid #cbd5e1;border-radius:6px;resize:none;">${esc(body0)}</textarea>
            </div>
            <div style="width:560px;flex:none;border-left:1px solid #e2e8f0;padding:12px 14px;overflow:auto;" data-list></div>
        </div>
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;padding:10px 18px 14px;border-top:1px solid #e2e8f0;">
            <span data-sum style="color:#64748b;font-size:12px;"></span>
            <span><button type="button" data-act="close" style="font:inherit;padding:6px 14px;border-radius:8px;border:1px solid #cbd5e1;background:#fff;cursor:pointer;">Close</button>
                <button type="button" data-act="send" style="font:inherit;padding:6px 14px;border-radius:8px;border:1px solid #1e3a8a;background:#1e3a8a;color:#fff;cursor:pointer;margin-left:6px;">Send</button></span>
        </div></div>`;
    const $ = (s) => back.querySelector(s);
    $('[data-regen]').onclick = () => { close(); openPartsMail({ serviceId, force: true }); };
    const stateHtml = (m) => m.state === 'sending' ? '<span style="color:#64748b;">sending…</span>'
        : m.state === 'ok' ? '<span style="color:#15803d;font-weight:600;">✓ sent</span>'
        : m.state ? `<span style="color:#b91c1c;" title="${esc(m.state)}">✗ ${esc(m.state.slice(0, 40))}</span>` : '';
    const render = () => {
        $('[data-list]').innerHTML = `<div style="font-weight:600;font-size:12px;color:#475569;margin-bottom:6px;">Who gets which file</div>` + list.map((m, i) => {
            const problem = !m.email ? 'no email address' : !m.file ? 'no music generated — use Generate PDFs' : '';
            const big = m.file && m.file.size > 20 * 1048576;
            return `<label style="display:grid;grid-template-columns:20px minmax(0,1fr) auto;gap:2px 8px;align-items:start;padding:6px 4px;border-bottom:1px solid #f1f5f9;${problem ? 'opacity:.6;' : 'cursor:pointer;'}">
                <input type="checkbox" data-i="${i}" ${m.pick ? 'checked' : ''} ${problem ? 'disabled' : ''} style="margin-top:3px;">
                <span style="min-width:0;"><b>${esc(m.name)}</b> <span style="color:#64748b;">· ${esc(m.role)}${m.status !== 'confirmed' ? ` · <span style="color:#b45309;">${esc(m.status)}</span>` : ''}</span>
                    <span style="display:block;font-size:12px;color:#64748b;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(m.email || '—')}</span>
                    <span style="display:block;font-size:12px;${problem ? 'color:#b91c1c;' : 'color:#334155;'}">${problem ? '⚠ ' + esc(problem) : `📎 ${esc(m.file.title)}.pdf · ${mb(m.file.size)}${big ? ' <b style="color:#b91c1c;">(too big for email?)</b>' : ''} · made ${esc(when(m.file.created))}`}</span></span>
                <span style="font-size:12px;white-space:nowrap;">${stateHtml(m)}</span></label>`;
        }).join('');
        const n = list.filter(m => m.pick).length;
        $('[data-sum]').textContent = `${n} of ${list.length} musicians selected · not-confirmed seats are unticked by default`;
    };
    render();
    $('[data-list]').addEventListener('change', (e) => { const i = e.target.dataset.i; if (i != null) { list[i].pick = e.target.checked; render(); } });
    const saveDraft = () => { try { localStorage.setItem(key, JSON.stringify({ subject: $('[data-f="subject"]').value, body: $('[data-f="body"]').value })); } catch {} };
    back.addEventListener('input', saveDraft);
    let busy = false;
    const close = () => { if (busy) return; back.remove(); document.removeEventListener('keydown', onKey, true); };
    const onKey = (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); } };
    document.addEventListener('keydown', onKey, true);
    $('[data-act="close"]').onclick = close;
    $('[data-act="send"]').onclick = async () => {
        const subject = $('[data-f="subject"]').value.trim(), body = $('[data-f="body"]').value;
        const todo = list.filter(m => m.pick && m.state !== 'ok');
        if (!subject || !body.trim()) { notify.info('Write a subject and a text first'); return; }
        if (!todo.length) { notify.info('Nobody selected (or everyone already got it)'); return; }
        if (!confirm(`Send ${todo.length} email${todo.length === 1 ? '' : 's'}, each with the musician's own music?`)) return;
        busy = true; $('[data-act="send"]').disabled = true;
        let ok = 0;
        for (const m of todo) {
            m.state = 'sending'; render();
            try { await post({ action: 'send', serviceId: Number(serviceId), userId: m.userId, role: m.role, subject, body }); m.state = 'ok'; ok++; }
            catch (e) { m.state = e.message || 'failed'; }
            render();
        }
        busy = false; $('[data-act="send"]').disabled = false;
        if (ok === todo.length) { notify.success(`${ok} email${ok === 1 ? '' : 's'} sent`); try { localStorage.removeItem(key); } catch {} }
        else notify.error(`${todo.length - ok} of ${todo.length} not sent — see the list`);
    };
    document.body.appendChild(back);
}
