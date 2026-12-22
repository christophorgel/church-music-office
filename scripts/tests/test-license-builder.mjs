/**
 * scripts/tests/test-license-builder.mjs — Copyright-Zeile nach Vorschrift (src/core/license-builder.js).
 * Run: node scripts/tests/test-license-builder.mjs
 */
import assert from 'node:assert/strict';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const { parseCredit, buildLine, sameHolder } = await import('file://' + resolve(root, 'src/core/license-builder.js'));
const { compactCredit } = await import('file://' + resolve(root, 'src/core/license-info.js'));
let passed = 0;
const test = (n, fn) => { fn(); passed++; console.log(`  ok - ${n}`); };
const line = (credit, title = 'X', source = 'onelicense') => buildLine(source, { title, ...parseCredit(credit) });

test('OneLicense, words under copyright, public-domain tune: © only on the words', () => {
    assert.equal(line('Text: Fred Pratt Green, 1903–2000, © 1969, Hope Publishing Company\nTune: CHRISTE SANCTORUM, 10 11 11 6; Paris Antiphoner, 1681'),
        'Words: Fred Pratt Green, © 1969 Hope Publishing Company; Music: Paris Antiphoner.');
});
test('music only (psalm text from the lectionary): "Music:", years kept', () => {
    assert.equal(line('Music: Owen Alstott, © 1977, 1990, OCP. All rights reserved.'), 'Music: Owen Alstott, © 1977, 1990 OCP.');
});
test('same person for words and music: "Words & Music:", holder read from the sheet when no publisher', () => {
    assert.equal(line('Text: Bernadette Farrell, b.1957\nTune: Bernadette Farrell, b.1957\n© 1993, 2000, Bernadette Farrell. Published by OCP.'),
        'Words & Music: Bernadette Farrell, © 1993, 2000 Bernadette Farrell. Published by OCP.');
});
test('pasted notice (08.10.2026): holder is a person, publisher at the end — and the line parses back to itself', () => {
    const f = { words: 'Gregory Norbet', music: 'Gregory Norbet', wordsYear: '1994', musicYear: '1994', wordsHolder: 'Gregory Norbet', musicHolder: 'Gregory Norbet', publisher: 'OCP' };
    const l = buildLine('onelicense', { title: 'Hosea', ...f });
    assert.equal(l, 'Words & Music: Gregory Norbet, © 1994 Gregory Norbet. Published by OCP.');
    const p = parseCredit(l);
    assert.deepEqual([p.words, p.music, p.musicYear, p.musicHolder, p.publisher], ['Gregory Norbet', 'Gregory Norbet', '1994', 'Gregory Norbet', 'OCP']);
    assert.equal(buildLine('onelicense', { title: 'Hosea', ...p }), l);
    // Bulletin-Kurzform kennt die Form
    assert.equal(compactCredit(l, 'onelicense'), '© 1994 Gregory Norbet, publ. OCP');
});
test('different holders per part, publisher already a holder → no "Published by"', () => {
    assert.equal(buildLine('onelicense', { words: 'ICEL', wordsYear: '2010', wordsHolder: 'ICEL', music: 'Ricky Manalo, CSP', musicYear: '2007, 2009', musicHolder: 'Ricky Manalo, CSP', publisher: 'OCP' }),
        'Words: ICEL, © 2010 ICEL; Music: Ricky Manalo, CSP, © 2007, 2009 Ricky Manalo, CSP. Published by OCP.');
    assert.equal(buildLine('onelicense', { words: 'Fred Pratt Green', wordsYear: '1969', wordsHolder: 'Hope Publishing Company', music: 'Paris Antiphoner', publisher: 'Hope Publishing' }),
        'Words: Fred Pratt Green, © 1969 Hope Publishing Company; Music: Paris Antiphoner.');
    assert.equal(buildLine('ccli', { title: 'Shout to the Lord', words: 'Darlene Zschech', music: 'Darlene Zschech', musicYear: '1993', musicHolder: 'Darlene Zschech', publisher: 'Hillsong Music' }),
        '“Shout to the Lord” words and music by Darlene Zschech © 1993 Darlene Zschech. Published by Hillsong Music.');
    assert.equal(sameHolder('GIA Publications, Inc.', 'GIA'), true);
    assert.equal(sameHolder('OCP', 'Gregory Norbet'), false);
});
test('no double period after "Inc."', () => {
    assert.equal(buildLine('onelicense', { words: 'David Haas', music: 'David Haas', musicYear: '1991', publisher: 'GIA Publications, Inc.' }), 'Words & Music: David Haas, © 1991 GIA Publications, Inc.');
});
test('CCLI, own permission (Maestro Music Press, Spiritus Editions), public domain', () => {
    assert.equal(buildLine('ccli', { title: '10,000 Reasons', words: 'Matt Redman', music: 'Jonas Myrin', musicYear: '2011', holder: 'Thankyou Music' }),
        '“10,000 Reasons” words by Matt Redman, music by Jonas Myrin © 2011 Thankyou Music.');
    assert.equal(buildLine('other', { title: 'I Am the Good Shepherd', music: 'Michael Upward', musicYear: '2017', publisher: 'Maestro Music Press' }),
        'Maestro Music Press\n“I Am the Good Shepherd” by Michael Upward © 2017');
    assert.equal(buildLine('other', { title: 'Psalm 23-I shall live in the house of the Lord', music: 'Julian Revie', musicYear: '2026', publisher: 'Spiritus Editions' }),
        'Spiritus Editions\n“Psalm 23-I shall live in the house of the Lord” by Julian Revie © 2026');
    assert.equal(buildLine('public-domain', { words: 'Reginald Heber', music: 'John Bacchus Dykes' }), 'Words: Reginald Heber; Music: John Bacchus Dykes. Public domain.');
});
test('the publisher is the rights holder in the line', () => {
    assert.equal(buildLine('onelicense', { music: 'Dan Schutte', words: 'Dan Schutte', musicYear: '1992', publisher: 'OCP' }), 'Words & Music: Dan Schutte, © 1992 OCP.');
    // gemeinfreies Lied aus einem OneLicense-Gesangbuch: © vor die Zeile (12.11.2026)
    assert.equal(buildLine('onelicense', { words: 'William Kethe; Thomas Ken', music: 'Louis Bourgeois' }), '© Words: William Kethe; Thomas Ken; Music: Louis Bourgeois.');
    assert.equal(buildLine('onelicense', { words: 'Robert Lowry', music: 'Robert Lowry' }), '© Words & Music: Robert Lowry.');
    assert.equal(buildLine('not-required', { music: 'X' }), '');
});
console.log(`\n${passed} tests passed`);
