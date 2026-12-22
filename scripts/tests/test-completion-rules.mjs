/**
 * scripts/tests/test-completion-rules.mjs
 * Unit-Tests fuer /src/core/archive-completion/rules.js gegen die gemeinsamen Faelle in
 * fixtures/completion-rules-cases.json (dieselben laufen in test-completion-rules.php).
 * Dazu reine Helfer aus collections.js, matching.js und pdf-tools.remapPageRange sowie ein
 * Import-Smoke-Test der DOM-Module (Browser-Pfade /src/… werden auf das Dateisystem gelegt).
 *
 * Run:  node scripts/tests/test-completion-rules.mjs
 *       node scripts/tests/test-completion-rules.mjs --dump   → JSON (Ergebnisse + Tabellen) fuer den PHP-Abgleich
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, resolve } from 'node:path';
import { register } from 'node:module';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../..');
const modUrl = (p) => pathToFileURL(resolve(root, p)).href;

const rules = await import(modUrl('src/core/archive-completion/rules.js'));
const fixture = JSON.parse(readFileSync(resolve(here, 'fixtures/completion-rules-cases.json'), 'utf8'));

/** Alle Kennzahlen eines Falls — dieselbe Liste baut test-completion-rules.php. */
export function evaluateCase(c) {
    const ctx = { ...(c.ctx || {}) };
    if (!ctx.categories) ctx.categories = fixture.categories;
    const w = c.work;
    const out = {
        ruleKeys: rules.categoryRuleKeys(w, ctx),
        required: rules.requiredFields(w, ctx),
        optional: rules.optionalFields(w, ctx),
        hidden: rules.hiddenFields(w, ctx),
        albumWide: rules.albumWideFields(w, ctx),
        cardRequired: rules.cardRequiredFields(w, ctx),
        missing: rules.missingRequired(w, ctx),
        complete: rules.isComplete(w, ctx),
        completed: rules.completedFlag(w, ctx),
        isAlbum: rules.isAlbum(w, ctx),
        filled: {}, shows: {}, hiddenChecks: {},
    };
    for (const f of Object.keys(c.expect.filled || {})) out.filled[f] = rules.fieldFilled(w, f);
    for (const f of Object.keys(c.expect.shows || {})) out.shows[f] = rules.showsField(w, f, ctx);
    for (const f of Object.keys(c.expect.hiddenChecks || {})) out.hiddenChecks[f] = rules.isHidden(w, f, ctx);
    return out;
}

if (process.argv.includes('--dump')) {
    process.stdout.write(JSON.stringify({
        tables: rules.RULE_TABLES,
        results: fixture.cases.map(evaluateCase),
    }));
    process.exit(0);
}

let passed = 0;
function test(name, fn) {
    try { fn(); passed++; console.log(`  ok - ${name}`); }
    catch (err) { console.log(`  FAIL - ${name}\n${err.message}`); process.exitCode = 1; }
}
async function testAsync(name, fn) {
    try { await fn(); passed++; console.log(`  ok - ${name}`); }
    catch (err) { console.log(`  FAIL - ${name}\n${err.stack || err.message}`); process.exitCode = 1; }
}

// ── 1) Regel-Faelle aus der Fixture ──
console.log('rules.js (fixture)');
for (const c of fixture.cases) {
    test(c.name, () => {
        const got = evaluateCase(c);
        for (const [k, v] of Object.entries(c.expect)) assert.deepEqual(got[k], v, `${k}`);
        assert.equal(got.completed, got.complete ? 1 : 0);
    });
}

test('ctx darf das categories-Array selbst sein', () => {
    const w = { CategoryID: 13, Title: 'a', ComposerID: 1 };
    assert.deepEqual(rules.requiredFields(w, fixture.categories), ['Title', 'ComposerID', 'Key', 'Difficulty', 'Instruments']);
    assert.equal(rules.isAlbum({ IsCollection: 0 }, fixture.categories), false);
});

// ── 2) collections.js ──
console.log('collections.js');
const col = await import(modUrl('src/core/archive-completion/collections.js'));
const works = [
    { id: 1, Title: 'Album', IsCollection: 0 },
    { id: 2, ParentWorkID: 1, PageStart: 5, Title: 'B' },
    { id: 3, ParentWorkID: '1', PageStart: 1, Title: 'A' },
    { WorksID: 4, Title: 'Flagged', IsCollection: '1' },
    { id: 5, Title: 'Single' },
];
test('workId / isPiece', () => {
    assert.equal(col.workId(works[3]), 4);
    assert.equal(col.isPiece(works[1]), true);
    assert.equal(col.isPiece(works[0]), false);
});
test('buildCollectionIndex / isCollection / isAlbum', () => {
    const idx = col.buildCollectionIndex(works);
    assert.deepEqual([...idx], ['1']);
    assert.equal(col.isCollection(works[0], idx), true);
    assert.equal(col.isCollection(works[3], idx), true);
    assert.equal(col.isCollection(works[4], idx), false);
    assert.equal(col.isCollection(works[0], works), true);    // Works-Array statt Index
    assert.equal(col.isAlbum(works[1], idx), false);
});
test('childrenOf sortiert nach PageStart', () => {
    assert.deepEqual(col.childrenOf(works[0], works).map(w => w.id), [3, 2]);
    assert.equal(col.childrenIndex(works).get('1').length, 2);
});
test('isCollectionMember / workDriveFileId', () => {
    assert.equal(col.isCollectionMember(works[0], works), true);
    assert.equal(col.isCollectionMember(works[4], works), false);
    const files = [{ WorksID: 5, drive_file_id: '' }, { WorksID: '5', drive_file_id: 'abc' }];
    assert.equal(col.workDriveFileId(works[4], files), 'abc');
    assert.equal(col.workDriveFileId(works[0], files), '');
});

// ── 3) matching.js ──
console.log('matching.js');
const m = await import(modUrl('src/core/archive-completion/matching.js'));
const composers = [
    { ComposerID: 10, LastName: 'Bach', FirstName: 'Johann Sebastian' },
    { ComposerID: 11, LastName: 'Bach', FirstName: 'Johann Christian' },
    { ComposerID: 12, LastName: 'Bach', FirstName: 'Carl Philipp Emanuel' },
    { ComposerID: 13, LastName: 'Dvořák', FirstName: 'Antonín' },
];
const tunes = [{ TunesID: 7, Tune: 'ANTIOCH' }, { id: 8, Tune: 'Hyfrydol' }];
test('matchKey', () => {
    assert.equal(m.matchKey('Dvořák, Antonín!'), 'dvorak antonin');
    assert.equal(m.titleKey('12. Joy to the World'), 'joy to the world');
});
test('matchComposerId', () => {
    assert.equal(m.matchComposerId('Dvorak, A.', composers), 13);
    assert.equal(m.matchComposerId('Bach, Johann Sebastian', composers), 10);
    assert.equal(m.matchComposerId('Bach, J.', composers), null);          // mehrdeutig
    assert.equal(m.matchComposerId('Bach, C. P. E.', composers), 12);
    assert.equal(m.matchComposerId('Carl Bach', composers), 12);
    assert.equal(m.matchComposerId('', composers), null);
});
test('matchTuneId / suggestTuneId', () => {
    assert.equal(m.matchTuneId('antioch', tunes), 7);
    assert.equal(m.matchTuneId('HYFRYDOL', tunes), 8);
    assert.equal(m.matchTuneId('nope', tunes), null);
    const idx = m.buildTitleTuneIndex([
        { Title: 'Joy to the World', TunesID: 7 }, { Title: '3. Joy to the world', TunesID: 7 },
        { Title: 'Joy to the World', TunesID: 9 }, { Title: 'Tie', TunesID: 1 }, { Title: 'Tie', TunesID: 2 },
    ]);
    assert.equal(m.suggestTuneId('Joy to the World', idx), '7');
    assert.equal(m.suggestTuneId('Tie', idx), null);                       // Gleichstand
    assert.equal(m.suggestTuneId('Unknown', idx), null);
});
await testAsync('ensureTuneId: Treffer ohne Schreiben, sonst POST ueber fetchImpl', async () => {
    let calls = 0;
    const list = [...tunes];
    const fake = async (url, init) => { calls++; assert.match(url, /db-proxy\.php\?table=Tunes/); assert.equal(JSON.parse(init.body).fields.Tune, 'NEW TUNE'); return { ok: true, json: async () => ({ data: { id: 99 } }) }; };
    assert.equal(await m.ensureTuneId('Antioch', { tunes: list, fetchImpl: fake }), 7);
    assert.equal(calls, 0);
    let stored = null;
    const ds = { setLocalData: (t, rows) => { stored = [t, rows.length]; } };
    assert.equal(await m.ensureTuneId('NEW TUNE', { tunes: list, fetchImpl: fake, dataService: ds }), 99);
    assert.equal(calls, 1);
    assert.deepEqual(stored, ['Tunes', 3]);
});

// ── 4) server-jobs.js (fetch gestubbt) ──
console.log('server-jobs.js');
const sj = await import(modUrl('src/core/archive-completion/server-jobs.js'));
await testAsync('runServerJob: Start, running, done', async () => {
    const seen = [];
    let n = 0;
    const fake = async (_url, init) => {
        const body = JSON.parse(init.body);
        seen.push(body.action);
        if (body.async) return { ok: true, status: 200, text: async () => JSON.stringify({ job: 'j1' }) };
        n++;
        const st = n < 2 ? { status: 'running', done: 1, total: 3 } : { status: 'done', result: { ok: true, pieces: [] } };
        return { ok: true, status: 200, text: async () => JSON.stringify(st) };
    };
    const progress = [];
    const res = await sj.runServerJob({ action: 'analyze_toc', drive_id: 'x' }, { fetchImpl: fake, pollMs: 1, onProgress: (s) => progress.push(s.done) });
    assert.deepEqual(res, { ok: true, pieces: [] });
    assert.deepEqual(seen, ['analyze_toc', 'toc_status', 'toc_status']);
    assert.deepEqual(progress, [1]);
});
await testAsync('runServerJob: Abbruch per signal → aborted + unknown', async () => {
    const ctrl = new AbortController();
    const fake = async (_url, init) => {
        const body = JSON.parse(init.body);
        if (body.async) return { ok: true, status: 200, text: async () => JSON.stringify({ job: 'j2' }) };
        ctrl.abort();
        return { ok: true, status: 200, text: async () => JSON.stringify({ status: 'running' }) };
    };
    const res = await sj.runServerJob({ action: 'rotate_pdf' }, { fetchImpl: fake, pollMs: 1, signal: ctrl.signal });
    assert.equal(res.aborted, true);
    assert.equal(res.unknown, true);
});
await testAsync('postArchive: kaputtes JSON → error', async () => {
    const fake = async () => ({ ok: false, status: 502, text: async () => '<html>' });
    const res = await sj.postArchive({ action: 'x' }, { fetchImpl: fake });
    assert.equal(res.error, 'Invalid server response');
});

// ── 5) Import-Smoke der DOM-Module ──
// Browser-Pfade (/src/…, /modules/…) auf das Dateisystem legen; globale Browser-Objekte
// minimal stubben, damit Top-Level-Code der Kern-Module (notifications, logger …) laeuft.
console.log('import smoke');
register('data:text/javascript,' + encodeURIComponent(`
    const ROOT = ${JSON.stringify(pathToFileURL(root).href)};
    export async function resolve(spec, ctx, next) {
        if (/^\\/(src|modules|api)\\//.test(spec)) return next(ROOT + spec.split('?')[0], ctx);
        return next(spec, ctx);
    }
`));
const noop = () => {};
const el = () => ({ style: {}, classList: { add: noop, remove: noop, toggle: noop, contains: () => false }, appendChild: noop, setAttribute: noop, addEventListener: noop, querySelector: () => null, querySelectorAll: () => [] });
globalThis.window ??= globalThis;
globalThis.document ??= { head: el(), body: el(), documentElement: el(), createElement: el, getElementById: () => null, querySelector: () => null, querySelectorAll: () => [], addEventListener: noop, removeEventListener: noop, readyState: 'complete' };
globalThis.localStorage ??= { getItem: () => null, setItem: noop, removeItem: noop };
globalThis.sessionStorage ??= globalThis.localStorage;
for (const k of ['navigator', 'location']) { try { globalThis[k] ??= {}; } catch { /* read-only in node */ } }
globalThis.indexedDB ??= undefined;
for (const mod of ['pdf-tools', 'options', 'composer-tools', 'occasion-panel', 'pieces-editor', 'styles']) {
    await testAsync(`import ${mod}.js`, async () => {
        const x = await import(modUrl(`src/core/archive-completion/${mod}.js`));
        assert.ok(Object.keys(x).length > 0);
    });
}
const pdf = await import(modUrl('src/core/archive-completion/pdf-tools.js')).catch(() => null);
if (pdf) {
    test('remapPageRange', () => {
        assert.deepEqual(pdf.remapPageRange(5, 8, [2, 6], 10), { start: 4, end: 6 });   // Seiten 5,7,8 bleiben → 4–6
        assert.deepEqual(pdf.remapPageRange(5, 5, [5], 10), null);
        assert.deepEqual(pdf.remapPageRange(5, null, [5, 9], 10), { start: 5, end: null });
        assert.deepEqual(pdf.remapPageRange(3, 6, [3, 6], 10), { start: 3, end: 4 });
    });
}
const opt = await import(modUrl('src/core/archive-completion/options.js')).catch(() => null);
if (opt) {
    test('options: composerOptions / refrainOptions / isVariousComposer', () => {
        const list = opt.composerOptions([{ ComposerID: 2, LastName: 'Zed' }, { ComposerID: 1, LastName: 'Anonymous', FirstName: 'X' }, { id: 3, LastName: 'Various Composers' }]);
        assert.deepEqual(list.map(o => o.label), ['Anonymous', 'Various Composers', 'Zed']);
        assert.equal(opt.isVariousComposer(3, [{ id: 3, LastName: 'Various Composers' }]), true);
        const refr = opt.refrainOptions(fixture.categories, [{ id: 9, CategoryID: 23, Title: 'B' }, { id: 8, CategoryID: 23, Title: 'A' }, { id: 7, CategoryID: 1, Title: 'C' }]);
        assert.deepEqual(refr, [{ value: 8, label: 'A' }, { value: 9, label: 'B' }]);
    });
}
const ct = await import(modUrl('src/core/archive-completion/composer-tools.js')).catch(() => null);
if (ct) {
    test('composer-tools: Zwei-Personen-Erkennung, Dubletten, Co-Composer-Wert', () => {
        assert.equal(ct.looksLikeTwoPeople('Bish, Diane', ''), true);
        assert.equal(ct.looksLikeTwoPeople('Rutter', 'John'), false);
        assert.equal(ct.looksLikeTwoPeople('Smith', 'Paul R., Jr.'), false);
        assert.equal(ct.looksLikeTwoPeople('Smith', 'Anna and Bob'), true);
        assert.equal(ct.findComposer([{ id: 4, LastName: 'Ständer', FirstName: '' }], 'Ständer', '')?.id, 4);
        assert.deepEqual(ct.additionalComposerIds({ ComposerID: 1, AdditionalComposers: '[1, 2, "2", 3]' }), ['2', '3']);
        assert.equal(ct.additionalComposersValue(['2', '1', 'x'], 1), '[2,"x"]');
        assert.equal(ct.additionalComposersValue([], 1), null);
    });
}

console.log(`\n${passed} passed${process.exitCode ? ' — FAILURES above' : ''}`);
