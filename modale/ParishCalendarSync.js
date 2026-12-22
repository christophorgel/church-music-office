/**
 * /modale/ParishCalendarSync.js — Pfarrkalender-Scan (Vorschau).
 *
 * Liest über api/parish-calendar-scan.php den öffentlichen St.-Ignatius-Kalender
 * und zeigt, welche Funerals/Weddings im Dienstplan angelegt werden WÜRDEN.
 * Bewusst NUR Vorschau (manuell angestoßen) — automatisches Eintragen folgt später.
 */

import { modalManager } from '/src/components/modal-manager.js';
import { escapeHtml } from '/src/core/utils.js';
import { logger } from '/src/core/logger.js';

const API = '/api/parish-calendar-scan.php';

function ensureStyle() {
    if (document.getElementById('parish-sync-css')) return;
    const s = document.createElement('style');
    s.id = 'parish-sync-css';
    s.textContent = `
    .psync-modal .psync-box{width:700px;max-width:96vw;max-height:84vh;display:flex;flex-direction:column;background:#1e2030;color:#e2e8f0;border:1px solid rgba(255,255,255,.08);border-radius:14px;overflow:hidden;box-shadow:0 24px 60px rgba(0,0,0,.6)}
    .psync-modal .psync-hd{display:flex;align-items:center;justify-content:space-between;flex-shrink:0;padding:16px 20px;background:#25293c;border-bottom:1px solid rgba(255,255,255,.07);font-size:16px;font-weight:700}
    .psync-modal .psync-x{background:none;border:none;font-size:24px;line-height:1;cursor:pointer;color:#8b91a7;padding:0 2px}
    .psync-modal .psync-x:hover{color:#fff}
    .psync-modal .psync-bd{padding:18px 20px;overflow-y:auto}
    .psync-modal .psync-load{display:flex;flex-direction:column;align-items:center;gap:12px;padding:34px 10px;color:#9aa0c0;font-size:13px;text-align:center}
    .psync-modal .psync-spin{width:34px;height:34px;border:3px solid rgba(255,255,255,.12);border-top-color:#6366f1;border-radius:50%;animation:psync-sp .8s linear infinite}
    @keyframes psync-sp{to{transform:rotate(360deg)}}
    .psync-modal table{width:100%;min-width:0;border-collapse:collapse;font-size:13px}
    .psync-modal th{text-align:left;padding:7px 9px;color:#9aa0c0;font-size:11px;text-transform:uppercase;letter-spacing:.4px;border-bottom:1px solid rgba(255,255,255,.1);background:#1e2030}
    .psync-modal td{padding:8px 9px;border-bottom:1px solid rgba(255,255,255,.05);vertical-align:middle;color:inherit}
    .psync-modal tr:hover td{background:rgba(255,255,255,.03)}
    .psync-modal .psync-badge{display:inline-block;padding:2px 10px;border-radius:10px;font-size:11px;font-weight:600;white-space:nowrap}
    .psync-modal .psync-new{background:rgba(34,197,94,.15);color:#4ade80}
    .psync-modal .psync-dup{background:rgba(148,163,184,.15);color:#94a3b8}
    .psync-modal .psync-meta{font-size:11.5px;color:#767c9a;margin-top:12px;display:flex;justify-content:space-between;align-items:center;gap:10px}
    .psync-modal .psync-refresh{background:none;border:1px solid rgba(255,255,255,.15);color:#9aa0c0;border-radius:6px;padding:4px 12px;font-size:12px;cursor:pointer}
    .psync-modal .psync-refresh:hover{border-color:#6366f1;color:#fff}
    .psync-modal .psync-note{margin-top:14px;padding:10px 12px;border:1px solid rgba(99,102,241,.35);background:rgba(99,102,241,.08);border-radius:8px;font-size:12px;color:#c7cbf0}
    .psync-modal .psync-empty{padding:30px 10px;text-align:center;color:#7a80a0;font-size:13px}`;
    document.head.appendChild(s);
}

export function openParishCalendarSync() {
    ensureStyle();
    const wrap = document.createElement('div');
    wrap.className = 'psync-modal';
    wrap.style.cssText = 'position:fixed;inset:0;display:flex;align-items:center;justify-content:center;padding:20px;';
    wrap.innerHTML = `
        <div class="psync-box">
            <div class="psync-hd"><span>⛪ Parish Calendar Scan</span><button type="button" class="psync-x" aria-label="Close">&times;</button></div>
            <div class="psync-bd"></div>
        </div>`;
    document.body.appendChild(wrap);
    const body = wrap.querySelector('.psync-bd');
    let pollTimer = null;
    const close = () => modalManager.close(wrap);
    wrap.addEventListener('click', e => { if (e.target === wrap) close(); });
    wrap.querySelector('.psync-x').onclick = close;
    modalManager.open(wrap, { closeOnBackdrop: true, closeOnEsc: true, onClose: el => { clearTimeout(pollTimer); el.remove(); } });

    function showLoading(hint) {
        body.innerHTML = `<div class="psync-load"><div class="psync-spin"></div><div>${escapeHtml(hint || 'Loading parish calendar…')}</div></div>`;
    }

    async function poll(force = false) {
        try {
            const r = await fetch(`${API}?action=scan&days=365${force ? '&force=1' : ''}`, { credentials: 'same-origin' });
            const d = await r.json();
            if (!r.ok || d.error) throw new Error(d.error || `HTTP ${r.status}`);
            if (d.pending) {
                showLoading(d.hint);
                pollTimer = setTimeout(() => poll(), 4000);
                return;
            }
            render(d);
        } catch (e) {
            logger.error('[ParishSync] scan failed', e);
            body.innerHTML = `<div class="psync-empty">Scan failed: ${escapeHtml(e.message)}<br><br><button type="button" class="psync-refresh">↻ Try again</button></div>`;
            body.querySelector('.psync-refresh').onclick = () => { showLoading(); poll(); };
        }
    }

    function render(d) {
        const props = d.proposals || [];
        const KIND = { funeral: ['⚱️', 'Funeral'], wedding: ['💒', 'Wedding Mass'], quinceanera: ['👑', 'Quinceañera'], baptism: ['💧', 'Baptism'] };
        const rows = props.map(p => {
            const [icon, label] = KIND[p.type] || ['📅', p.type];
            const status = p.exists
                ? `<span class="psync-badge psync-dup" title="${escapeHtml((p.existing || []).map(x => `#${x.id} ${x.time}`).join(', '))}">already scheduled</span>`
                : `<span class="psync-badge psync-new">NEW — would be created</span>`;
            return `<tr>
                <td style="white-space:nowrap">${escapeHtml(p.weekday)} ${escapeHtml(p.date)}</td>
                <td>${escapeHtml(p.time || '—')}</td>
                <td style="white-space:nowrap">${icon} ${label}</td>
                <td title="${escapeHtml(p.summary)}">${escapeHtml(p.name || p.summary)}</td>
                <td>${status}</td>
            </tr>`;
        }).join('');

        body.innerHTML = props.length
            ? `<table><thead><tr><th>Date</th><th>Time</th><th>Type</th><th>Name</th><th>Status</th></tr></thead><tbody>${rows}</tbody></table>
               <div class="psync-meta"><span>Range: ${escapeHtml(d.window?.from || '')} – ${escapeHtml(d.window?.to || '')} · Calendar as of: ${escapeHtml(d.fetched_at || '')}</span>
               <button type="button" class="psync-refresh" title="Reload calendar from server (~1 min)">↻ Reload</button></div>
               <div class="psync-note">🤖 The daily cron job creates new entries automatically and announces them via the bell. Rules: “Funeral(s)” → Funeral · “Wedding” on Saturday in C-Main (excluding Anniversary) → Wedding Mass · “Quinceaneras” in C-Main (excluding Rehearsal) → Quinceañera.</div>`
            : `<div class="psync-empty">No funerals, weddings or baptisms found in range ${escapeHtml(d.window?.from || '')} – ${escapeHtml(d.window?.to || '')}.</div>
               <div class="psync-meta"><span>Calendar as of: ${escapeHtml(d.fetched_at || '')}</span><button type="button" class="psync-refresh">↻ Reload</button></div>`;
        body.querySelector('.psync-refresh')?.addEventListener('click', () => { showLoading('Reloading calendar (~1 minute)…'); poll(true); });
    }

    showLoading();
    poll();
}
