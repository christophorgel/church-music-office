/**
 * /src/core/help-view.js
 * Help for one screen, drawn into an element: title, the overview of its manual page, further
 * pages, and the link to the full article. Used by the panel under the top bar (help-tab.js) and
 * by the strip inside a dialog (help-dialog.js), so both look and behave the same.
 *
 * The text comes from api/help.php?action=context, which renders the same Markdown the manual
 * at /help/ is made of.
 */

import { eventBus, EVENTS } from '/src/core/event-bus.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/* Last answer per screen, shared by every view: shown at once when help opens again. */
const answers = new Map();

/*
 * The full article opens in a new tab so that the work on screen stays as it is. The installed
 * app (home screen, no tabs) has no second tab to open: there the manual replaces the app, and
 * its "Back to the app" link leads back.
 */
function installedApp() {
    return window.matchMedia?.('(display-mode: standalone)').matches || window.navigator.standalone === true;
}
const linkTarget = () => (installedApp() ? '' : ' target="_blank" rel="noopener"');

/**
 * @param {HTMLElement} el         where the help is drawn
 * @param {object} o
 * @param {string} o.titleId       id for the title (the element's aria-labelledby points at it)
 * @param {() => void} o.onClose   called when a close button is used
 * @param {() => void} [o.onExpired] the session ran out while asking
 */
export function createHelpView(el, { titleId, onClose, onExpired }) {
    let request = 0;      // counts fetches: an answer for a screen the reader has left is dropped
    let shown = null;     // the cache key of what is drawn
    let asked = null;     // { key, fallback } of the last show()

    function frame(title, bodyHtml, { busy = false, footerHtml = '' } = {}) {
        return `
      <div class="help-panel-head">
        <div class="help-panel-heading" aria-live="polite">
          <span class="help-panel-eyebrow">Help</span>
          <h2 class="help-panel-title" id="${esc(titleId)}" tabindex="-1">${esc(title)}</h2>
        </div>
        <button type="button" class="help-panel-x" data-help-close aria-label="Close help">&times;</button>
      </div>
      <div class="help-panel-body" tabindex="0" role="group" aria-labelledby="${esc(titleId)}"${busy ? ' aria-busy="true"' : ''}>${bodyHtml}</div>
      <div class="help-panel-foot">${footerHtml}<button type="button" class="help-panel-close" data-help-close>Close</button></div>`;
    }

    /* Opening moves focus to the text. A refresh leaves focus alone, unless it sat on something
       the refresh just replaced: then the text takes it, so it is not lost to the page behind. */
    function paint(html, keepFocus) {
        const hadFocus = el.contains(document.activeElement);
        el.innerHTML = html;
        if (!installedApp()) {
            // Links inside the overview lead to the manual too.
            el.querySelectorAll('.help-panel-text a[href^="/help/"]').forEach((a) => { a.target = '_blank'; a.rel = 'noopener'; });
        }
        // A church's note may link anywhere. Wherever it leads, the work on screen stays.
        el.querySelectorAll('.help-panel-note-body a[href]').forEach((a) => {
            if (installedApp() && /^\/help\/(\?p=[a-z0-9\/-]+)?(#[a-z0-9-]*)?$/.test(a.getAttribute('href'))) return;
            a.target = '_blank'; a.rel = 'noopener';
        });
        // The text takes the focus, not the title: with it the arrow keys scroll the help.
        if (!keepFocus || hadFocus) el.querySelector('.help-panel-body')?.focus({ preventScroll: true });
    }

    /* A view without a page of its own shows the page of its tab, and a dialog the page for its
       kind of dialog, which needs no remark. Only the page of last resort is announced as what
       it is. */
    function paintAnswer(answer, keepFocus) {
        const related = (answer.related || []).filter(Boolean);
        // What this church added to the page comes first: a local rule outranks the general text.
        const note = answer.note?.html
            ? `<section class="help-panel-note"><h3 class="help-panel-note-title">Notes for ${esc(answer.church || 'your church')}</h3>
                 <div class="help-panel-note-body is-clamped">${answer.note.html}</div>
                 <button type="button" class="help-panel-note-more" data-help-note-more hidden>Read more</button></section>`
            : '';
        const body = `
        ${answer.exact || answer.matched !== '*' ? '' : '<p class="help-panel-general">This screen has no help page of its own yet. This is the general help.</p>'}
        ${note}
        <div class="help-panel-text">${answer.overviewHtml || ''}</div>
        ${related.length ? `<p class="help-panel-related"><span>Related:</span> ${related.map((p) => `<a href="${esc(p.url)}"${linkTarget()}>${esc(p.title)}</a>`).join(' <span aria-hidden="true">·</span> ')}</p>` : ''}`;
        const footer = `<a class="help-panel-more" href="${esc(answer.url)}"${linkTarget()}>Read the full article</a>`;
        paint(frame(answer.title || 'Help', body, { footerHtml: footer }), keepFocus);
        // A long note is cut after a few lines; "Read more" only when something is cut. Asked
        // again when a picture in the note has loaded: it can make the note longer.
        const noteBody = el.querySelector('.help-panel-note-body');
        const more = el.querySelector('[data-help-note-more]');
        if (noteBody && more) {
            const fit = () => { if (more.isConnected) more.hidden = noteBody.scrollHeight <= noteBody.clientHeight + 1; };
            fit();
            noteBody.querySelectorAll('img').forEach((img) => img.addEventListener('load', fit, { once: true }));
        }
    }

    /** Fetch and draw the help for a screen. fallback = the key to try before the general page. */
    async function show(key, { fallback = '', keepFocus = true } = {}) {
        asked = { key, fallback };
        const cacheKey = key + '\n' + fallback;
        const mine = ++request;
        const known = answers.get(cacheKey);
        if (known) paintAnswer(known, keepFocus);
        else paint(frame('Loading…', '<div class="help-panel-skeleton"><span></span><span></span><span></span></div>', { busy: true }), keepFocus);
        shown = cacheKey;

        let answer;
        try {
            const query = 'action=context&key=' + encodeURIComponent(key) + (fallback ? '&fallback=' + encodeURIComponent(fallback) : '');
            const res = await fetch('/api/help.php?' + query, { credentials: 'same-origin', cache: 'no-store' });
            if (mine !== request) return;          // the reader has moved on
            if (res.status === 401) { onExpired?.(); eventBus.emit(EVENTS.AUTH_SESSION_EXPIRED); return; }
            if (!res.ok) throw new Error('HTTP ' + res.status);
            answer = await res.json();
        } catch {
            if (mine !== request) return;
            if (!known) {                          // an earlier answer stays on screen
                paint(frame('Help', `
        <p class="help-panel-message">Help could not be loaded.</p>
        <p class="help-panel-actions">
          <button type="button" class="btn btn-secondary btn-sm" data-help-retry>Try again</button>
          <a href="/help/"${linkTarget()}>Browse the manual</a>
        </p>`), true);
            }
            return;
        }
        if (mine !== request) return;
        // The text itself is compared too: a setting or a list it shows can change while the page does not.
        const changed = !known || known.stamp !== answer.stamp || known.slug !== answer.slug || known.overviewHtml !== answer.overviewHtml;
        answers.set(cacheKey, answer);
        if (changed) paintAnswer(answer, true);
    }

    /* The keys that move through a text stay with the help. Pages and dialogs listen for them on
       the document (the arrows go to the next service, move through the archive list, or turn
       the page of a score preview), and would otherwise act behind the help someone is reading. */
    el.addEventListener('keydown', (e) => {
        if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'PageUp', 'PageDown', 'Home', 'End'].includes(e.key)) e.stopPropagation();
    });
    el.addEventListener('click', (e) => {
        const more = e.target.closest('[data-help-note-more]');
        if (more) {
            more.previousElementSibling?.classList.remove('is-clamped');
            more.remove();
            // The button had the focus and is gone: the text takes it, so that it stays with the help.
            el.querySelector('.help-panel-body')?.focus({ preventScroll: true });
            return;
        }
        if (e.target.closest('[data-help-close]')) onClose();
        else if (e.target.closest('[data-help-retry]') && asked) show(asked.key, { fallback: asked.fallback });
    });

    return {
        show,
        /** Is this screen the one drawn? */
        shows: (key, fallback = '') => shown === key + '\n' + fallback,
        /** Stop caring about an answer that is on its way, and empty the element. */
        clear() { request++; shown = null; asked = null; el.innerHTML = ''; },
    };
}
