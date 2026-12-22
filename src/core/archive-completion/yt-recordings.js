/**
 * /src/core/archive-completion/yt-recordings.js
 * „🎬 Recordings (YouTube)" — drei YouTube-Treffer zum Anhören, abspielbar direkt an Ort und
 * Stelle (wie Complete), mit „✓ Use as link". Gleiche Darstellung wie in Complete (Review-Karte), hier fuer Formulare,
 * deren Werk es noch nicht gibt (Import-Review): gewaehlte Links merkt sich der Aufrufer und
 * legt sie nach dem Import als ExternalLinks an.
 */

import { logger } from '/src/core/logger.js';
import { escapeHtml } from '/src/core/utils.js';

const resultCache = new Map();   // Suchtext → Promise<items> (Session)

function injectCss() {
    if (document.getElementById('yt-rec-css')) return;
    const s = document.createElement('style');
    s.id = 'yt-rec-css';
    s.textContent = `
        .ytr-head { display: flex; align-items: center; gap: 8px; font-size: .75rem; font-weight: 700; text-transform: uppercase;
            letter-spacing: .04em; color: #b91c1c; margin: 4px 0 6px; }
        .ytr-head .ytr-again { margin-left: auto; text-transform: none; letter-spacing: 0; font-weight: 600; }
        .ytr-results { display: flex; flex-direction: column; gap: 8px; }
        .ytr-item { display: flex; align-items: flex-start; gap: 10px; width: 100%; background: #fff;
            border: 1px solid #e5e7eb; border-radius: 9px; padding: 6px; box-sizing: border-box; }
        .ytr-item.is-chosen { border-color: #86efac; background: #f0fdf4; }
        .ytr-player { position: relative; width: 140px; aspect-ratio: 16 / 9; flex-shrink: 0; border-radius: 6px;
            overflow: hidden; cursor: pointer; background: #000; }
        .ytr-thumb { width: 100%; height: 100%; object-fit: cover; display: block; }
        .ytr-play { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; color: #fff;
            font-size: 2.6rem; text-shadow: 0 2px 8px rgba(0,0,0,.6); background: rgba(0,0,0,.22); transition: background .15s ease; }
        .ytr-player:hover .ytr-play { background: rgba(0,0,0,.12); }
        .ytr-meta { display: flex; flex-direction: column; gap: 3px; min-width: 0; flex: 1; }
        .ytr-title { font-size: .82rem; font-weight: 600; color: #1f2937; overflow: hidden; text-overflow: ellipsis;
            display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; }
        .ytr-use { align-self: flex-start; margin-top: 2px; border-color: #86efac; color: #166534; }
        .ytr-use:hover { background: #f0fdf4; }
        .ytr-item.is-chosen .ytr-use { background: #166534; color: #fff; border-color: #166534; }
        .ytr-muted { font-size: .8rem; color: #94a3b8; }
        .ytr--column .ytr-item { flex-direction: column; align-items: stretch; gap: 6px; }
        .ytr--column .ytr-player { width: 100%; }
        .ytr--column .ytr-head { flex-wrap: wrap; }
        .ytr-player.playing { cursor: default; }
        .ytr-mount, .ytr-player iframe { width: 100%; height: 100%; border: none; display: block; }
    `;
    document.head.appendChild(s);
}

// YouTube IFrame-Player-API einmalig laden (teilt sich window.YT mit Complete).
let ytApiPromise = null;
function loadYtApi() {
    if (window.YT && window.YT.Player) return Promise.resolve();
    if (ytApiPromise) return ytApiPromise;
    ytApiPromise = new Promise((resolve) => {
        const prev = window.onYouTubeIframeAPIReady;
        window.onYouTubeIframeAPIReady = () => { if (typeof prev === 'function') prev(); resolve(); };
        if (!document.getElementById('yt-iframe-api')) {
            const s = document.createElement('script');
            s.id = 'yt-iframe-api';
            s.src = 'https://www.youtube.com/iframe_api';
            document.head.appendChild(s);
        }
    });
    return ytApiPromise;
}

// Thumbnail → eingebetteter Player an Ort und Stelle, startet beim Klick (wie Complete: playYt).
function playYt(playerEl, vid) {
    if (!vid || playerEl.classList.contains('playing')) return;
    playerEl.classList.add('playing');
    playerEl.innerHTML = '<div class="ytr-mount"></div>';
    const mount = playerEl.querySelector('.ytr-mount');
    loadYtApi().then(() => {
        if (!mount || !mount.isConnected) return;
        /* global YT */
        new YT.Player(mount, {
            width: '100%', height: '100%', videoId: vid,
            host: 'https://www.youtube-nocookie.com',
            playerVars: { autoplay: 1, controls: 1, rel: 0, modestbranding: 1, iv_load_policy: 3, playsinline: 1, fs: 1 },
            events: { onReady: (e) => { try { e.target.playVideo(); } catch (_) {} } },
        });
    }).catch(err => logger.error('[yt-recordings] YT API load failed:', err));
}

/**
 * Abschnitt in `container` zeichnen und (bei Bedarf) suchen.
 *
 * @param {Element} container
 * @param {object}  o
 * @param {string}  o.query              Suchtext (Titel + Komponist); leer → nichts anzeigen
 * @param {Function} o.isChosen          (url) → bool
 * @param {Function} o.onToggle          (url) → void — „Use as link" an/aus
 * @param {Function} [o.onAgain]         „↻ Search again": liefert den neuen Suchtext (z. B. nach Titel-Aenderung)
 * @param {'row'|'column'} [o.layout='row']  column: Bild ueber dem Titel (schmale Seitenspalte)
 */
export function mountYtRecordings(container, { query, isChosen, onToggle, onAgain, layout = 'row' }) {
    injectCss();
    container?.classList.toggle('ytr--column', layout === 'column');
    const q = String(query || '').replace(/\s+/g, ' ').trim();
    if (!container) return;
    if (!q) { container.innerHTML = ''; return; }
    container.innerHTML = `
        <div class="ytr-head">🎬 Recordings (YouTube)
            <button type="button" class="cmp-mini-btn ytr-again" data-ytr-again title="Search again with the current title and composer">↻ Search again</button></div>
        <div class="ytr-results" data-ytr-results><div class="ytr-muted">Searching YouTube…</div></div>`;
    container.querySelector('[data-ytr-again]').onclick = () => {
        resultCache.delete(q);
        const next = onAgain?.() ?? query;
        resultCache.delete(String(next || '').replace(/\s+/g, ' ').trim());
        mountYtRecordings(container, { query: next, isChosen, onToggle, onAgain, layout });
    };
    const results = container.querySelector('[data-ytr-results]');

    const render = (items) => {
        if (!results.isConnected) return;
        if (items.length) loadYtApi().catch(() => {});   // vorab laden: sonst geht der erste Klick beim Nachladen verloren
        if (!items.length) { results.innerHTML = '<div class="ytr-muted">No videos found.</div>'; return; }
        results.innerHTML = items.map(it => {
            const chosen = !!isChosen?.(it.url);
            return `
            <div class="ytr-item${chosen ? ' is-chosen' : ''}">
                <div class="ytr-player" data-vid="${escapeHtml(it.videoId)}" title="Play">
                    <img class="ytr-thumb" src="${escapeHtml(it.thumbnail)}" alt="" loading="lazy">
                    <span class="ytr-play">▶</span>
                </div>
                <div class="ytr-meta">
                    <span class="ytr-title">${escapeHtml(it.title)}</span>
                    <button type="button" class="cmp-mini-btn ytr-use" data-url="${escapeHtml(it.url)}"
                        title="${chosen ? 'Click to not add this link' : 'Added as an external link to the new work after the import'}">${chosen ? '✓ Linked after import' : '✓ Use as link'}</button>
                </div>
            </div>`;
        }).join('');
        const paintItem = (url) => {
            const b = [...results.querySelectorAll('.ytr-use')].find(x => x.dataset.url === url);
            if (!b) return;
            const chosen = !!isChosen?.(url);
            b.closest('.ytr-item')?.classList.toggle('is-chosen', chosen);
            b.textContent = chosen ? '✓ Linked after import' : '✓ Use as link';
        };
        results.querySelectorAll('.ytr-player').forEach(p => p.addEventListener('click', () => playYt(p, p.dataset.vid)));
        results.querySelectorAll('.ytr-use').forEach(b => b.addEventListener('click', () => {
            onToggle?.(b.dataset.url);
            paintItem(b.dataset.url);
        }));
    };

    // Ein Suchlauf je Suchtext — auch wenn das Formular waehrenddessen neu zeichnet
    if (!resultCache.has(q)) {
        const p = fetch(`/api/youtube-search.php?q=${encodeURIComponent(q)}&max=3`, { credentials: 'same-origin' })
            .then(r => r.json())
            .then(d => { if (d.error) throw new Error(d.error); return Array.isArray(d.items) ? d.items : []; });
        p.catch(() => { if (resultCache.get(q) === p) resultCache.delete(q); });
        resultCache.set(q, p);
    }
    resultCache.get(q).then(render).catch(err => {
        logger.error('[yt-recordings] youtube search failed:', err);
        if (results.isConnected) results.innerHTML = `<div class="ytr-muted">${escapeHtml(err?.message || 'Search failed.')}</div>`;
    });
}
