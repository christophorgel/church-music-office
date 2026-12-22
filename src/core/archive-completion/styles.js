/**
 * /src/core/archive-completion/styles.js
 * Laedt completion.css einmal per <link> (wie us-datetime.js). Die Regeln sind auf die
 * Wurzeln der Bausteine gescoped (.cbe-overlay/.cbe-inline, .cmp-occ, .cmp-cocomp,
 * .delpg-overlay) und duerfen deshalb global haengen bleiben.
 */

export function ensureCompletionCss() {
    if (typeof document === 'undefined' || !document.head) return;
    if (document.getElementById('archive-completion-css')) return;
    const v = document.querySelector('meta[name="app-version"]')?.content || Date.now();
    const link = document.createElement('link');
    link.id = 'archive-completion-css';
    link.rel = 'stylesheet';
    link.href = `/src/core/archive-completion/completion.css?v=${v}`;
    document.head.appendChild(link);
}
