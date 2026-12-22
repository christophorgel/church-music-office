/**
 * scripts/tests/test-js-imports.mjs
 * Every named import of a local module must exist: a browser stops the whole module graph when
 * one imported name is missing (SyntaxError: ... does not provide an export named ...), and
 * nothing else would notice before the tab is opened.
 *
 * Checks every tracked .js/.mjs file and the inline <script type="module"> blocks of the tracked
 * .php files: `import { a, b as c } from '<path>'`, `import d from '<path>'` and
 * `export { a } from '<path>'` with a local path ('/…', './…', '../…') must point at an existing
 * file that exports those names (export function/const/let/var/class, export { … } with `as`,
 * export default, export * from … followed through). A path with PHP in it (`<?=`) is checked
 * when the PHP is only in its query (`?v=<?= … ?>`), and skipped otherwise.
 *
 * Run: node scripts/tests/test-js-imports.mjs
 */

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, posix, resolve } from 'node:path';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const tracked = execFileSync('git', ['ls-files'], { cwd: root, encoding: 'utf8' }).split('\n').filter(Boolean);

// ── Reading a module ────────────────────────────────────────────────────────

/* Statements are only recognized at the start of a line, so the import examples in doc comments
   (" * import { … }") and in strings that do not start a line are left alone. */
const IMPORT_RE = /^[ \t]*import\s+(?:([\w$]+)\s*,?\s*)?(?:\{([^}]*)\})?\s*from\s*(['"])([^'"\n]+)\3/gm;
const EXPORT_FROM_RE = /^[ \t]*export\s*\{([^}]*)\}\s*from\s*(['"])([^'"\n]+)\2/gm;
const EXPORT_DECL_RE = /^[ \t]*export\s+(?:async\s+)?(?:function\s*\*?|class|const|let|var)\s+([\w$]+)/gm;
const EXPORT_LIST_RE = /^[ \t]*export\s*\{([^}]*)\}/gm;
const EXPORT_DEFAULT_RE = /^[ \t]*export\s+default\b/m;
const EXPORT_STAR_RE = /^[ \t]*export\s*\*\s*(?:as\s+([\w$]+)\s*)?from\s*(['"])([^'"\n]+)\2/gm;

/** "a, b as c" → [{ imported: 'a', local: 'a' }, { imported: 'b', local: 'c' }] */
function specifiers(list) {
    return list.split(',').map(s => s.replace(/\/\/.*$|\/\*[\s\S]*?\*\//gm, '').trim()).filter(Boolean).map(s => {
        const m = /^([\w$]+)(?:\s+as\s+([\w$]+))?$/.exec(s);
        return m ? { imported: m[1], local: m[2] || m[1] } : { imported: s, local: s };
    });
}

const isLocal = (spec) => /^(\/|\.\/|\.\.\/)/.test(spec);

/** The repository path a specifier points at, from the repository path of the importing file. */
function target(spec, fromPath) {
    const clean = spec.split(/[?#]/)[0];
    return clean.startsWith('/') ? posix.normalize(clean.slice(1)) : posix.normalize(posix.join(posix.dirname(fromPath), clean));
}

const sources = new Map();
function source(path) {
    if (!sources.has(path)) {
        const abs = resolve(root, path);
        sources.set(path, existsSync(abs) ? readFileSync(abs, 'utf8') : null);
    }
    return sources.get(path);
}

const exportCache = new Map();
/** The names a module exports, 'default' included; null when the file does not exist. */
function exportsOf(path, seen = new Set()) {
    if (exportCache.has(path)) return exportCache.get(path);
    const code = source(path);
    if (code === null) return null;
    if (seen.has(path)) return new Set();   // a cycle of export * adds nothing new
    seen.add(path);
    const names = new Set();
    for (const m of code.matchAll(EXPORT_DECL_RE)) names.add(m[1]);
    for (const m of code.matchAll(EXPORT_LIST_RE)) for (const s of specifiers(m[1])) names.add(s.local);
    if (EXPORT_DEFAULT_RE.test(code)) names.add('default');
    for (const m of code.matchAll(EXPORT_STAR_RE)) {
        if (m[1]) { names.add(m[1]); continue; }
        if (!isLocal(m[3])) continue;
        for (const n of exportsOf(target(m[3], path), seen) || []) if (n !== 'default') names.add(n);
    }
    exportCache.set(path, names);
    return names;
}

/** The imports of a piece of code: [{ spec, names: ['a', 'default', …], line }]. */
function importsOf(code) {
    const out = [];
    const lineOf = (index) => code.slice(0, index).split('\n').length;
    for (const m of code.matchAll(IMPORT_RE)) {
        if (!m[1] && m[2] === undefined) continue;   // import 'x' / import * as x
        const names = [];
        if (m[1]) names.push('default');
        if (m[2] !== undefined) names.push(...specifiers(m[2]).map(s => s.imported));
        out.push({ spec: m[4], names, line: lineOf(m.index) });
    }
    for (const m of code.matchAll(EXPORT_FROM_RE)) {
        out.push({ spec: m[3], names: specifiers(m[1]).map(s => s.imported), line: lineOf(m.index) });
    }
    return out;
}

// ── The checker itself: it must find a missing export and a missing file ──────
{
    sources.set('__fixture__/b.js', "const y = 1;\nexport { y as z };\nexport * from './c.js';");
    sources.set('__fixture__/c.js', 'export function w() {}\nexport default 1;');
    sources.set('__fixture__/missing.js', null);
    const code = "import { z, w } from './b.js';\nimport { nope } from './b.js';\nimport { a } from './missing.js';\nimport d from './c.js';";
    const found = [];
    for (const { spec, names } of importsOf(code)) {
        const ex = exportsOf(target(spec, '__fixture__/a.js'));
        if (ex === null) { found.push(`missing ${spec}`); continue; }
        for (const n of names) if (!ex.has(n)) found.push(`no ${n}`);
    }
    assert.deepEqual(found, ['no nope', 'missing ./missing.js'], 'the checker must report a missing export and a missing file');
    console.log('  ok - the checker reports a missing export and a missing file');
}

// ── The check ───────────────────────────────────────────────────────────────

const units = [];   // { path, code, lineOffset }
for (const path of tracked) {
    if (/\.m?js$/.test(path)) {
        const code = source(path);
        if (code !== null) units.push({ path, code, lineOffset: 0 });
    } else if (path.endsWith('.php')) {
        const code = source(path);
        if (code === null || !code.includes('module')) continue;
        for (const m of code.matchAll(/<script\b[^>]*\btype\s*=\s*["']module["'][^>]*>([\s\S]*?)<\/script>/gi)) {
            const start = m.index + m[0].indexOf('>') + 1;
            units.push({ path, code: m[1], lineOffset: code.slice(0, start).split('\n').length - 1 });
        }
    }
}

const problems = [];
let checked = 0;
for (const { path, code, lineOffset } of units) {
    for (const { spec, names, line } of importsOf(code)) {
        if (!isLocal(spec) || spec.split('?')[0].includes('<')) continue;
        const where = `${path}:${line + lineOffset}`;
        const file = target(spec, path);
        const names2 = exportsOf(file);
        if (names2 === null) { problems.push(`${where}: '${spec}' does not exist (${file})`); continue; }
        for (const name of names) {
            checked++;
            if (!names2.has(name)) problems.push(`${where}: '${spec}' has no export named ${name}`);
        }
    }
}

assert.ok(units.length > 100, `only ${units.length} modules found: is this the repository?`);
assert.ok(checked > 500, `only ${checked} imported names found: is the pattern still right?`);
if (problems.length) {
    console.log(problems.map(p => `FAIL ${p}`).join('\n'));
    console.log(`\n${problems.length} broken import(s) in ${units.length} modules`);
    process.exit(1);
}
console.log(`  ok - ${checked} imported names in ${units.length} modules all exist`);
