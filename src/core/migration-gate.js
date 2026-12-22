/**
 * Screen for an admin while database migrations are pending (api/migration-status.php).
 *
 * The server lets only admins sign in until `php scripts/migrate.php` has run. Instead of the
 * app, which may need the missing columns and tables, they see which migrations are waiting.
 * "Check again" asks the server once more and resolves when nothing is pending.
 *
 * A database that has never been tracked (`untracked`: no migration is recorded at all) gets
 * both commands and when each applies: `--baseline` when its schema is already current, since a
 * plain run would apply every migration again, and the plain run when it is behind.
 *
 * @param {object}   status
 * @param {string[]} status.pending     migration names from login.php / session.php
 * @param {boolean}  status.untracked
 * @param {object}   opts
 * @param {Function} opts.recheck   async, returns the current status, or null to leave the
 *                                  screen as it is (the caller is navigating away)
 * @param {Function} opts.signOut
 * @returns {Promise<void>} resolves once the migrations have run
 */
export function showMigrationGate(status, { recheck, signOut }) {
    return new Promise((resolve) => {
        document.getElementById('migration-gate')?.remove();
        const page = document.createElement('div');
        page.id = 'migration-gate';
        page.className = 'login-page';
        page.style.display = 'flex';
        page.innerHTML = `
            <div class="login-card" role="alertdialog" aria-labelledby="migration-gate-title">
                <div class="login-header">
                    <h1 id="migration-gate-title">Database update required</h1>
                    <p class="subtitle">This version of the app needs database migrations that haven't run yet. Until they have, only admins can sign in.</p>
                </div>
                <div id="migration-gate-how"></div>
                <p id="migration-gate-count" style="margin-bottom:6px;"></p>
                <ul id="migration-gate-list" style="margin:0 0 16px 18px;max-height:180px;overflow:auto;font-size:13px;"></ul>
                <div id="migration-gate-note" class="alert alert-error" style="display:none;"></div>
                <button type="button" class="btn btn-primary" id="migration-gate-recheck" style="width:100%;">Check again</button>
                <div style="text-align:center;margin-top:12px;">
                    <a href="#" id="migration-gate-signout" style="color:#3b82f6;font-size:13px;text-decoration:none;">Sign out</a>
                </div>
            </div>`;

        const list = page.querySelector('#migration-gate-list');
        const count = page.querySelector('#migration-gate-count');
        const note = page.querySelector('#migration-gate-note');
        const how = page.querySelector('#migration-gate-how');
        const text = (t) => {
            const p = Object.assign(document.createElement('p'), { textContent: t });
            p.style.margin = '10px 0 6px';
            return p;
        };
        const command = (c) => {
            const pre = document.createElement('pre');
            pre.style.cssText = 'background:#f1f5f9;border-radius:8px;padding:10px 12px;font-size:12px;white-space:pre-wrap;overflow-wrap:anywhere;';
            pre.appendChild(Object.assign(document.createElement('code'), { textContent: c }));
            return pre;
        };
        const render = ({ pending, untracked }) => {
            how.replaceChildren(...(untracked ? [
                text('This database has no migration history yet, so every migration counts as pending. Which command to run on the server depends on its schema (see migrations/README.md).'),
                text('Already current, for example just set up from an up-to-date data/schema.sql: mark the migrations as applied without running them.'),
                command('php scripts/migrate.php --baseline'),
                text('Behind, for example an older database from before migrations were tracked: run them.'),
                command('php scripts/migrate.php'),
            ] : [
                text('Run this on the server, then check again:'),
                command('php scripts/migrate.php'),
            ]));
            count.textContent = `${pending.length} pending migration${pending.length === 1 ? '' : 's'}:`;
            list.replaceChildren(...pending.map(n => Object.assign(document.createElement('li'), { textContent: n })));
        };
        render(status);

        const btn = page.querySelector('#migration-gate-recheck');
        btn.addEventListener('click', async () => {
            btn.disabled = true;
            note.style.display = 'none';
            try {
                const now = await recheck();
                if (!now) return;
                if (!now.pending.length) { page.remove(); resolve(); return; }
                render(now);
                note.textContent = 'There are still pending migrations.';
            } catch {
                note.textContent = 'Could not check. Please try again.';
            }
            note.style.display = 'block';
            btn.disabled = false;
        });
        page.querySelector('#migration-gate-signout').addEventListener('click', (e) => { e.preventDefault(); signOut(); });

        document.body.appendChild(page);
        btn.focus();
    });
}
