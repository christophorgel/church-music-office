/**
 * help.js: the script of the user manual (help/index.php). The pages work without it; it adds
 * the search box, folds the two lists away on a narrow screen, and makes "Back to the app"
 * return to where the reader came from.
 */
(function () {
    'use strict';

    // ── Lists that fold on a narrow screen ──
    document.querySelectorAll('.help-disclosure').forEach((button) => {
        button.addEventListener('click', () => {
            if (!window.matchMedia('(max-width: 860px)').matches) return;   // wide: a plain label
            button.setAttribute('aria-expanded', button.getAttribute('aria-expanded') === 'true' ? 'false' : 'true');
        });
    });

    /*
     * "Back to the app": the address the reader came from, kept for this tab. Opened in a new
     * tab there is none, then the link goes to the start page.
     */
    const back = document.getElementById('help-back');
    if (back) {
        try {
            const from = document.referrer ? new URL(document.referrer) : null;
            if (from && from.origin === location.origin && !from.pathname.startsWith('/help/')) {
                from.searchParams.delete('next');   // the sign-in page on the way here: not a loop back
                sessionStorage.setItem('helpReturn', from.pathname + from.search + from.hash);
            }
            const saved = sessionStorage.getItem('helpReturn');
            if (saved && saved.startsWith('/') && !saved.startsWith('//')) back.setAttribute('href', saved);
        } catch { /* storage switched off: the link keeps pointing at the start page */ }
    }

    // ── This church's note on the page (administrators) ──
    const csrf = document.querySelector('meta[name="csrf-token"]')?.content || '';
    async function post(action, payload) {
        const res = await fetch('/api/help.php?action=' + action, {
            method: 'POST', credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
            body: JSON.stringify(payload),
        });
        const data = await res.json().catch(() => ({}));
        /* Signed out while writing: stay on the page. Leaving for the sign-in page would take the
           text along with it. */
        if (res.status === 401) throw new Error('You are signed out. Copy your text, sign in again, then reload this page and paste it.');
        if (!res.ok) throw new Error(data.message || 'Could not save.');
        return data;
    }
    const el = (tag, props = {}, ...children) => {
        const node = Object.assign(document.createElement(tag), props);
        node.append(...children);
        return node;
    };

    const noteBox = document.getElementById('help-church-note');
    const noteData = (() => {
        try { return JSON.parse(document.getElementById('help-note-data')?.textContent || 'null'); } catch { return null; }
    })();
    if (noteBox && noteData) {
        let saved = noteData.body || '';
        let version = noteData.version || '';   // the note this form starts from: the server refuses a save over a newer one
        let dirty = false;
        // What is on the page now, so that Cancel can put it back: first what the server drew.
        let shown = {
            html: noteBox.querySelector('.help-church-note-body')?.innerHTML || '',
            edited: (noteBox.querySelector('.help-church-note-edited')?.textContent || '').replace(/^Last edited /, ''),
        };
        window.addEventListener('beforeunload', (e) => { if (dirty) { e.preventDefault(); e.returnValue = ''; } });

        /** The note as it reads, with the button to change it. */
        function showNote(html, edited, message) {
            dirty = false;
            shown = { html, edited };
            // A note can be text that prints nothing (a rule, an empty heading): then there is no box,
            // only the button, as the server draws it.
            const prints = !!saved && html.replace(/<(?!img\b)[^>]*>/g, '').trim() !== '';
            noteBox.classList.toggle('is-empty', !prints);
            const parts = [];
            if (prints) {
                const body = el('div', { className: 'help-church-note-body' });
                body.innerHTML = html;   // rendered by the server, raw HTML shown as text
                parts.push(el('h2', { className: 'help-church-note-title' }, 'Notes for ' + noteData.church), body);
                if (edited) parts.push(el('p', { className: 'help-church-note-edited' }, 'Last edited ' + edited));
            }
            const button = el('button', { type: 'button', className: 'help-note-edit' }, saved ? 'Edit note' : 'Add a note for ' + noteData.church);
            button.addEventListener('click', showForm);
            const actions = el('p', { className: 'help-church-note-actions' }, button);
            if (message) actions.append(el('span', { className: 'help-note-status', role: 'status' }, message));
            parts.push(actions);
            noteBox.replaceChildren(...parts);
            if (message) button.focus();
        }

        function showForm() {
            const area = el('textarea', { id: 'help-note-text', className: 'help-note-text', rows: 6, maxLength: noteData.max, value: saved,
                placeholder: 'Add anything your church does differently on this screen.' });
            const status = el('p', { className: 'help-note-status', role: 'status' });
            const preview = el('div', { className: 'help-church-note-body help-note-preview', hidden: true });
            const save = el('button', { type: 'button', className: 'help-note-save' }, 'Save');
            const previewBtn = el('button', { type: 'button' }, 'Preview');
            const cancel = el('button', { type: 'button' }, 'Cancel');
            const confirmRow = el('p', { className: 'help-note-confirm', hidden: true });
            const row = el('p', { className: 'help-note-buttons' }, save, previewBtn, cancel);
            if (saved) {
                const del = el('button', { type: 'button', className: 'help-note-delete' }, 'Delete note');
                del.addEventListener('click', () => ask('Delete this note for everyone at ' + noteData.church + '?', 'Yes, delete', () => store('')));
                row.append(del);
            }
            const busy = (on) => row.querySelectorAll('button').forEach((b) => { b.disabled = on; });

            /* A question in the page itself, with the two answers as buttons. */
            function ask(question, yes, then) {
                const yesBtn = el('button', { type: 'button', className: 'help-note-yes' }, yes);
                const noBtn = el('button', { type: 'button' }, 'Keep editing');
                yesBtn.addEventListener('click', then);
                noBtn.addEventListener('click', () => { confirmRow.hidden = true; area.focus(); });
                confirmRow.replaceChildren(el('span', {}, question + ' '), yesBtn, noBtn);
                confirmRow.hidden = false;
                yesBtn.focus();
            }
            async function store(text) {
                busy(true);
                confirmRow.hidden = true;
                save.textContent = 'Saving…';
                status.textContent = '';
                try {
                    const data = await post('note', { slug: noteData.slug, body: text, version });
                    saved = data.note ? data.note.body : '';
                    version = data.version || '';
                    /* Deleted, and still a note: the page had another one under a former address,
                       which it shows from now on. */
                    const done = !data.deleted ? 'Saved.'
                        : data.note ? 'Note deleted. This page now shows the note it had under its former address.' : 'Note deleted.';
                    showNote(data.note ? data.note.html : '', data.note ? data.note.edited : '', done);
                } catch (e) {
                    busy(false);
                    save.textContent = 'Save';
                    status.textContent = (e.message || 'Could not save.') + ' Your text is still here.';
                }
            }
            area.addEventListener('input', () => { dirty = area.value !== saved; });
            save.addEventListener('click', () => store(area.value));
            previewBtn.addEventListener('click', async () => {
                if (!preview.hidden) { preview.hidden = true; previewBtn.textContent = 'Preview'; return; }
                try {
                    const data = await post('note-preview', { body: area.value });
                    preview.innerHTML = data.html || '<p><em>Nothing to show yet.</em></p>';
                    preview.hidden = false;
                    previewBtn.textContent = 'Hide preview';
                } catch (e) { status.textContent = e.message || 'The preview could not be loaded.'; }
            });
            cancel.addEventListener('click', () => {
                const leave = () => showNote(shown.html, shown.edited, '');
                if (dirty) ask('Discard what you changed?', 'Discard', leave);
                else leave();
            });
            noteBox.classList.remove('is-empty');
            noteBox.replaceChildren(
                el('h2', { className: 'help-church-note-title' }, 'Notes for ' + noteData.church),
                el('label', { htmlFor: 'help-note-text', className: 'help-note-label' }, 'What should people at ' + noteData.church + ' know about this page?'),
                area,
                el('p', { className: 'help-note-hint' }, 'Shown above the text of this page, in the manual and in the help inside the app. You can use Markdown: **bold**, lists with "-", and [links](https://example.org).'),
                preview, row, confirmRow, status);
            area.focus();
        }

        noteBox.querySelector('.help-note-edit')?.addEventListener('click', showForm);
    }

    // Notes whose page is gone (/help/?notes=1): delete, after asking in the page.
    document.querySelectorAll('.help-lost-note').forEach((box) => {
        const button = box.querySelector('.help-lost-note-delete');
        button?.addEventListener('click', async () => {
            if (button.dataset.sure !== '1') { button.dataset.sure = '1'; button.textContent = 'Yes, delete it for good'; return; }
            button.disabled = true;
            try {
                await post('note-delete', { id: Number(box.dataset.noteId) });
                box.remove();
            } catch (e) {
                button.disabled = false;
                button.textContent = (e.message || 'Could not delete.') + ' Try again';
            }
        });
    });

    // ── Search ──
    const box = document.getElementById('help-search');
    const input = document.getElementById('help-search-input');
    const results = document.getElementById('help-search-results');
    if (!box || !input || !results) return;

    const MIN_LENGTH = 2;
    const MAX_RESULTS = 12;
    let index = null;          // [{ title, summary, section, headings, audience, url }]
    let myAudiences = [];
    let loading = null;
    let failed = false;
    let leaving = false;       // the session ran out: on the way to the sign-in page
    let everyone = box.dataset.all === '1';   // search every audience, like the topics list
    let selected = -1;

    function load() {
        if (index || loading || leaving) return loading;
        failed = false;
        loading = fetch('/api/help.php?action=search-index', { credentials: 'same-origin' })
            .then((res) => {
                if (res.status === 401) { leaving = true; location.href = '/?next=' + encodeURIComponent('/help/' + location.search + location.hash); return null; }
                if (!res.ok) throw new Error('HTTP ' + res.status);
                return res.json();
            })
            .then((data) => {
                if (!data) return;
                index = data.pages || [];
                myAudiences = data.audiences || [];
            })
            .catch(() => { failed = true; })
            .finally(() => { loading = null; render(); });
        return loading;
    }

    /** Pages that match every word of the query, best first. */
    function search(query, all) {
        const words = query.toLowerCase().split(/\s+/).filter(Boolean);
        const hits = [];
        for (const page of index) {
            if (!all && !page.audience.some((a) => myAudiences.includes(a))) continue;
            const title = page.title.toLowerCase();
            const summary = page.summary.toLowerCase();
            const headings = page.headings.join(' \n ').toLowerCase();
            let score = 0;
            let heading = '';
            for (const word of words) {
                if (title.includes(word)) score += 10;
                else if (headings.includes(word)) { score += 4; heading = heading || page.headings.find((h) => h.toLowerCase().includes(word)) || ''; }
                else if (summary.includes(word)) score += 2;
                else { score = 0; break; }
            }
            if (score) hits.push({ page, score, heading });
        }
        hits.sort((a, b) => b.score - a.score);
        return hits.slice(0, MAX_RESULTS);
    }

    function message(text) {
        const p = document.createElement('p');
        p.className = 'help-search-message';
        p.textContent = text;
        return p;
    }

    function show(nodes) {
        results.replaceChildren(...nodes);
        results.hidden = nodes.length === 0;
        input.setAttribute('aria-expanded', nodes.length ? 'true' : 'false');
        selected = -1;
    }

    function render() {
        const query = input.value.trim();
        if (query.length < MIN_LENGTH) { show([]); return; }
        if (leaving) { show([]); return; }
        if (failed) { show([message('Search is unavailable. Browse the sections instead.')]); return; }
        if (!index) { show([message('Loading search…')]); load(); return; }

        const hits = search(query, everyone);
        if (hits.length) {
            show(hits.map(({ page, heading }, i) => {
                const a = document.createElement('a');
                a.href = page.url;
                a.id = 'help-hit-' + i;
                a.setAttribute('role', 'option');
                a.setAttribute('aria-selected', 'false');
                const title = document.createElement('strong');
                title.textContent = page.title || 'User manual';
                const detail = document.createElement('small');
                detail.textContent = [page.section, heading || page.summary].filter(Boolean).join(' · ');
                a.append(title, detail);
                return a;
            }));
            return;
        }

        const none = message('No results for “' + query + '”. ');
        if (!everyone && search(query, true).length) {
            const more = document.createElement('button');
            more.type = 'button';
            more.textContent = 'Search all audiences';
            more.addEventListener('click', () => { everyone = true; render(); input.focus(); });
            none.append(more);
        } else {
            none.append('Try another word, or browse the sections.');
        }
        show([none]);
    }

    function select(next) {
        const options = results.querySelectorAll('a[role="option"]');
        if (!options.length) return;
        selected = (next + options.length) % options.length;
        options.forEach((o, i) => o.setAttribute('aria-selected', i === selected ? 'true' : 'false'));
        input.setAttribute('aria-activedescendant', options[selected].id);
        options[selected].scrollIntoView({ block: 'nearest' });
    }

    input.addEventListener('focus', load, { once: true });
    // Typing again tries the index again: one failed request does not end search for the visit.
    input.addEventListener('input', () => { failed = false; render(); });
    input.addEventListener('keydown', (e) => {
        if (e.key === 'ArrowDown') { e.preventDefault(); select(selected + 1); }
        else if (e.key === 'ArrowUp') { e.preventDefault(); select(selected - 1); }
        else if (e.key === 'Enter') {
            const options = results.querySelectorAll('a[role="option"]');
            const target = options[selected] || options[0];
            if (target) { e.preventDefault(); location.href = target.href; }
        } else if (e.key === 'Escape') {
            if (!results.hidden) { e.preventDefault(); show([]); }
        }
    });
    /* A click inside the box keeps the results open, even one on a button that render() has just
       replaced ("Search all audiences"): its target is no longer in the box, but its path is. */
    document.addEventListener('click', (e) => { if (!e.composedPath().includes(box)) show([]); });
})();
