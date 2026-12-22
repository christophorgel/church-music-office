/**
 * scripts/tests/test-choir-octavo.mjs
 * Unit tests for /src/core/choir-octavo.js (a piece with an Octavo file counts as a choir piece)
 * and fileTypeFromFileName() in /src/core/file-type-names.js (upload type from the file name).
 *
 * Run: node scripts/tests/test-choir-octavo.mjs
 */

import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const { octavoChoirWorkIds, octavoRuleAppliesToCategory, isOctavoTypeName } = await import('file://' + resolve(here, '../../src/core/choir-octavo.js'));
const { fileTypeFromFileName, fileTypeFromPdfText } = await import('file://' + resolve(here, '../../src/core/file-type-names.js'));

let passed = 0;
function test(name, fn) { fn(); passed++; console.log(`  ok - ${name}`); }

const categories = [
    { id: 1, Category: 'Choir' }, { id: 3, Category: 'Orchestra' }, { id: 4, Category: 'HymnTune' },
    { id: 6, Category: 'Liturgy' }, { id: 28, Category: 'Liturgy (Communion)' }, { id: 13, Category: 'Organ +' },
];
const fileTypes = [{ id: 2, Type: 'Octavo' }, { id: 6, Type: 'Full Score' }];
const works = [
    { id: 10, CategoryID: 1 },   // Choir, Octavo
    { id: 11, CategoryID: 3 },   // Orchestra, Octavo
    { id: 12, CategoryID: 3 },   // Orchestra, only a full score
    { id: 13, CategoryID: 4 },   // HymnTune, Octavo
    { id: 14, CategoryID: 28 },  // Liturgy (Communion), Octavo
    { id: 15, CategoryID: 13 },  // Organ +, Octavo
    { id: 16, CategoryID: 99 },  // unknown category, Octavo
];
const files = [10, 11, 13, 14, 15, 16].map(w => ({ WorksID: w, FileTypes: 2 })).concat([{ WorksID: 12, FileTypes: 6 }, { WorksID: 11, FileTypes: 6 }]);

test('Octavo type names, old and new', () => {
    assert.equal(isOctavoTypeName('Octavo'), true);
    assert.equal(isOctavoTypeName(' chorsatz '), true);
    assert.equal(isOctavoTypeName('Full Score'), false);
});

test('the rule leaves out Choir, HymnTune and the Liturgy family', () => {
    for (const n of ['Choir', 'HymnTune', 'Liturgy', 'Liturgy (Communion)', 'Liturgy (Mass Settings)', 'Gregorian Chant', '']) {
        assert.equal(octavoRuleAppliesToCategory(n), false, n);
    }
    for (const n of ['Orchestra', 'Organ +', 'Organ (Hymn Tune Playing)', 'Ensemble', 'Other', 'Piano']) {
        assert.equal(octavoRuleAppliesToCategory(n), true, n);
    }
});

test('only pieces outside Choir, hymns and liturgy with an Octavo file', () => {
    assert.deepEqual([...octavoChoirWorkIds({ works, files, fileTypes, categories })].sort(), ['11', '15']);
});

test('ids and categories read through accessors, type ids under other keys', () => {
    const nested = works.map(w => ({ fields: { WorksID: w.id, CategoryID: w.CategoryID } }));
    const got = octavoChoirWorkIds({
        works: nested, files, categories: categories.map(c => ({ CategoryID: c.id, Category: c.Category })),
        fileTypes: [{ TypeID: 2, Type: 'Chorsatz' }],
        workId: w => w.fields.WorksID, workCategory: w => w.fields.CategoryID,
    });
    assert.deepEqual([...got].sort(), ['11', '15']);
});

test('nothing without an Octavo type, files or arguments', () => {
    assert.equal(octavoChoirWorkIds({ works, files, fileTypes: [{ id: 6, Type: 'Full Score' }], categories }).size, 0);
    assert.equal(octavoChoirWorkIds({ works, files: [], fileTypes, categories }).size, 0);
    assert.equal(octavoChoirWorkIds().size, 0);
});

test('file type from a publisher file name', () => {
    assert.equal(fileTypeFromFileName('Silent Night-Inst Parts.pdf'), 'Instrumental Part');
    assert.equal(fileTypeFromFileName('Silent Night-Full Score.pdf'), 'Full Score');
    assert.equal(fileTypeFromFileName('Silent Night-Choral.pdf'), 'Octavo');
    assert.equal(fileTypeFromFileName('Praise the Lord - Brass Quartet Percussion  Organ EPRINT-Score.pdf'), 'Full Score');
    assert.equal(fileTypeFromFileName('Te Deum - Stimmen.pdf'), 'Instrumental Part');
});

test('undecided names keep the default type', () => {
    assert.equal(fileTypeFromFileName('Angels from the Realms of Glory-Score  Parts.pdf'), null);   // both in one file
    assert.equal(fileTypeFromFileName('Choral Fantasy.pdf'), null);                                  // no hyphen: a title
    assert.equal(fileTypeFromFileName('Score.pdf'), null);
    assert.equal(fileTypeFromFileName('Mass in G - Kyrie.pdf'), null);
    assert.equal(fileTypeFromFileName(''), null);
    assert.equal(fileTypeFromFileName(null), null);
});

test('file type from a notation-program export name (Dorico: NN - Instrument - Title)', () => {
    assert.equal(fileTypeFromFileName('01 - Violin 1 - Joy to the World2.pdf'), 'Instrumental Part');
    assert.equal(fileTypeFromFileName('09 - Trumpet (Bb) 2 - Joy to the World2.pdf'), 'Instrumental Part');
    assert.equal(fileTypeFromFileName('10 - Timpani - Joy to the World2.pdf'), 'Instrumental Part');
    assert.equal(fileTypeFromFileName('05 - Choir - Joy to the World2.pdf'), 'Octavo');
    assert.equal(fileTypeFromFileName('01 - Partitur - Joy to the World2.pdf'), 'Full Score');
    assert.equal(fileTypeFromFileName('03 - Gloria - Mass in G.pdf'), null);   // a movement, not a part
});

test('file type from the text of the first PDF page', () => {
    assert.equal(fileTypeFromPdfText('Violin 1 Joy to the World George F. Haendel'), 'Instrumental Part');
    assert.equal(fileTypeFromPdfText('Trumpet in B♭ 2 Joy to the World'), 'Instrumental Part');
    assert.equal(fileTypeFromPdfText('Joy to the World Flute Oboe Trumpet in B♭ 1 Timpani Choir Violin 1 Viola Violoncello'), 'Full Score');
    assert.equal(fileTypeFromPdfText('Joy to the World Ch. Vln. 1 Vln. 2 Vla. Vc.'), 'Full Score');
    assert.equal(fileTypeFromPdfText('Choir Joy to the World 1. Joy to the world, the Lord is come!'), 'Octavo');
    assert.equal(fileTypeFromPdfText('SATB and Organ Soprano Alto Tenor Bass Organ'), 'Octavo');
    assert.equal(fileTypeFromPdfText('  '), null);                       // scan without text
    assert.equal(fileTypeFromPdfText('Joy to the World, the Lord is come'), null);
});

console.log(`${passed} tests passed (choir-octavo)`);
