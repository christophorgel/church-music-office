/**
 * scripts/tests/test-license-info.mjs — Lizenz-Regeln je Werk (src/core/license-info.js).
 * Run: node scripts/tests/test-license-info.mjs
 */
import assert from 'node:assert/strict';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const {
    effectiveSource, isCongregational, copyrightLine, needsCopyrightLine, missingInfo, piecesHash,
    acknowledgmentFooter, setOneLicenseHymnals, setWorkIndex, parentOf, inheritsFrom, entryOf, compactCredit,
} = await import('file://' + resolve(root, 'src/core/license-info.js'));

let passed = 0;
function test(name, fn) { fn(); passed++; console.log(`  ok - ${name}`); }

setOneLicenseHymnals([{ id: 1, ReportOneLicense: 1 }, { id: 2, ReportOneLicense: 0 }]);
const hymn = (extra = {}) => ({ id: 9, CategoryID: 4, ...extra });

test('effectiveSource: own entry wins', () => {
    assert.equal(effectiveSource(hymn({ LicenseSource: 'ccli', HymnalsID: 1 })), 'ccli');
});
test('effectiveSource: hymnal flag → OneLicense', () => {
    assert.equal(effectiveSource(hymn({ HymnalsID: 1 })), 'onelicense');
    // Das frühere Werk-Häkchen zählt nicht mehr (Migration 171 hat es in LicenseSource übertragen)
    assert.equal(effectiveSource(hymn({ ReportOneLicense: 1 })), '');
    assert.equal(effectiveSource(hymn({ HymnalsID: 2 })), '');
});
test('public domain is never derived — only set by hand', () => {
    assert.equal(effectiveSource(hymn({ CopyrightText: 'Text: Traditional\nTune: LASST UNS ERFREUEN' })), '');
    assert.equal(effectiveSource(hymn({ HymnalsID: 1, CopyrightText: 'Text: Traditional' })), 'onelicense', 'the hymnal default still applies');
    assert.equal(effectiveSource(hymn({ LicenseSource: 'public-domain' })), 'public-domain');
});
test('isCongregational: hymns, psalms, Mass settings yes — choir and organ no', () => {
    assert.ok(isCongregational({ CategoryID: 4 }) && isCongregational({ CategoryID: 5 }) && isCongregational({ CategoryID: 22 }));
    assert.ok(!isCongregational({ CategoryID: 1 }) && !isCongregational({ CategoryID: 30 }));
    assert.ok(isCongregational({ CategoryID: 28 }), 'communion antiphons are reported');
});
test('copyrightLine joins the scanned lines', () => {
    assert.equal(copyrightLine({ CopyrightText: 'Text: A, © 2000, GIA\nTune: B' }), 'Text: A, © 2000, GIA; Tune: B');
});
test('missingInfo: unknown license, missing credit, complete', () => {
    assert.deepEqual(missingInfo(hymn()), ['license']);
    assert.deepEqual(missingInfo(hymn({ LicenseSource: 'onelicense' })), ['copyright']);
    assert.deepEqual(missingInfo(hymn({ LicenseSource: 'onelicense', CopyrightText: '© 1990 OCP' })), []);
    assert.deepEqual(missingInfo({ id: 3, CategoryID: 1, LicenseSource: 'onelicense' }), [], 'choir piece needs no credit line');
    assert.deepEqual(missingInfo(hymn({ LicenseSource: 'public-domain' })), [], 'set by hand: nothing missing');
    assert.deepEqual(missingInfo(null), ['license']);
});
test('needsCopyrightLine only for printed licensed pieces', () => {
    assert.ok(needsCopyrightLine(hymn({ LicenseSource: 'ccli' })));
    assert.ok(!needsCopyrightLine(hymn({ LicenseSource: 'public-domain' })));
});
test('piecesHash ignores order and duplicates', () => {
    assert.equal(piecesHash([30, '10', 10, 2]), '2,10,30');
});
test('acknowledgmentFooter names only the licenses used', () => {
    const n = { onelicense: '706271', ccli: '1841121' };
    assert.equal(acknowledgmentFooter(new Set(['onelicense']), n), 'All rights reserved. Reprinted under ONELICENSE.NET #706271.');
    assert.equal(acknowledgmentFooter(new Set(['onelicense', 'ccli']), n),
        'All rights reserved. Reprinted under ONELICENSE.NET #706271. CCLI License #1841121.');
    assert.equal(acknowledgmentFooter(new Set(['public-domain']), n), '');
});

test('Mass parts inherit license and credit from their setting', () => {
    const setting = { id: 100, Title: 'Mass of Spirit and Grace', CategoryID: 22, LicenseSource: 'onelicense', CopyrightText: '© 2011 OCP' };
    const holy = { id: 101, Title: 'Holy', CategoryID: 22, ParentWorkID: 100 };
    const own = { id: 102, Title: 'Amen', CategoryID: 22, ParentWorkID: 100, CopyrightText: '© 2012 OCP' };
    setWorkIndex([setting, holy, own]);
    assert.equal(parentOf(holy), setting);
    assert.equal(effectiveSource(holy), 'onelicense');
    assert.equal(copyrightLine(holy), '© 2011 OCP');
    assert.equal(copyrightLine(own), '© 2012 OCP', 'own line wins');
    assert.deepEqual(missingInfo(holy), []);
    setWorkIndex([]);
});

test('a part inherits only from a collection by the same composer', () => {
    const band = { id: 200, Title: 'Respond & Acclaim 2026', CategoryID: 9, ComposerID: 220, LicenseSource: 'onelicense', CopyrightText: 'Music: Owen Alstott, © 1977, 1990, OCP.' };
    const alstott = { id: 201, CategoryID: 9, ParentWorkID: 200, ComposerID: 220 };
    const mine = { id: 202, CategoryID: 9, ParentWorkID: 200, ComposerID: 223 };
    const noComposer = { id: 203, CategoryID: 9, ParentWorkID: 200 };
    setWorkIndex([band, alstott, mine, noComposer]);
    assert.equal(inheritsFrom(alstott), band);
    assert.equal(inheritsFrom(mine), null, 'own verse in an OCP book');
    assert.equal(effectiveSource(mine), '');
    assert.equal(copyrightLine(mine), '');
    assert.equal(entryOf(mine), mine, 'its own entry');
    assert.equal(entryOf(noComposer), band);
    setWorkIndex([]);
});

test('compactCredit: unser Kurzmuster fürs Bulletin', () => {
    assert.equal(compactCredit('Text © 2010, ICEL. All rights reserved. Used with permission.\nMusic © 2007, 2009, Ricky Manalo, CSP. Published by OCP. All rights reserved.', 'onelicense'),
        'Text © 2010 ICEL; Music © 2007, 2009 Ricky Manalo, CSP, publ. OCP');
    assert.equal(compactCredit('Text: Ascribed to St. Patrick; James Quinn, SJ, 1919–2010, © 1969, James Quinn, SJ. Published by OCP.\nTune: BUNESSAN, 5 5 5 4 D; Gaelic melody', 'onelicense'),
        '© 1969 James Quinn, SJ, publ. OCP');
    assert.equal(compactCredit('© 1991, Sisters of St. Benedict. Published by OCP.', 'onelicense'), '© 1991 Sisters of St. Benedict, publ. OCP');
    assert.equal(compactCredit('Text: Traditional\nTune: LASST UNS ERFREUEN', 'onelicense'), '© Words: Traditional', 'OneLicense ohne ©: © vorn, nur Namen');
    assert.equal(compactCredit('Text: Traditional\nTune: LASST UNS ERFREUEN', 'ccli'), '', 'sonst ohne © nichts');
    assert.equal(compactCredit('Text: Psalm 100; William Kethe, d. c.1593; Doxology, Thomas Ken, 1637–1711\nTune: OLD HUNDREDTH, LM; Louis Bourgeois, c.1510–1561', 'onelicense'),
        '© Words: Psalm 100; William Kethe; Doxology, Thomas Ken; Music: Louis Bourgeois');
    assert.equal(compactCredit('Text: Henry van Dyke, 1852–1933, alt.\nTune: HYMN TO JOY, 8 7 8 7 D; arr. from Ludwig van Beethoven, 1770–1827, by Edward Hodges, 1796–1867', 'onelicense'),
        '© Words: Henry van Dyke; Music: arr. from Ludwig van Beethoven, by Edward Hodges');
    // OneLicense ohne Jahr: © vorn (license-builder.js) → so gedruckt
    assert.equal(compactCredit('© Words: William Kethe; Thomas Ken; Music: Louis Bourgeois.', 'onelicense'), '© Words: William Kethe; Thomas Ken; Music: Louis Bourgeois');
    assert.deepEqual(missingInfo(hymn({ LicenseSource: 'onelicense', CopyrightText: '© Words: William Kethe; Music: Louis Bourgeois.' })), []);
    assert.equal(compactCredit('Spiritus Editions\n“Psalm 23” by Julian Revie © 2026', 'other'), '“Psalm 23” by Julian Revie © 2026, Spiritus Editions');
});
test('compactCredit ist stabil: Kurzform bleibt Kurzform', () => {
    for (const t of ['Text © 2010 ICEL; Music © 2007, 2009 Ricky Manalo, CSP, publ. OCP', '© 1977, 1990 OCP', '© 1991 Sisters of St. Benedict, publ. OCP'])
        assert.equal(compactCredit(t, 'onelicense'), t);
});
test('missingInfo: Angabe ohne © wird gemeldet (nocopyright) — außer bei OneLicense (© kommt automatisch davor)', () => {
    assert.deepEqual(missingInfo(hymn({ LicenseSource: 'onelicense', CopyrightText: 'Text: Traditional\nTune: OLD 100TH' })), []);
    assert.deepEqual(missingInfo(hymn({ LicenseSource: 'ccli', CopyrightText: 'Text: Traditional\nTune: OLD 100TH' })), ['nocopyright']);
    assert.deepEqual(missingInfo(hymn({ LicenseSource: 'public-domain', CopyrightText: 'Text: Traditional' })), []);
});

console.log(`\n${passed} tests passed`);
