#!/usr/bin/env node
/**
 * scripts/tests/test-archive-layouts.mjs
 * Strukturelle Checks der Archive-Layout-JSONs (Task 2026-06-11):
 *  - alle layouts/archive-*.json parsen
 *  - modalWidth == "1100px" + modalMaxHeight == "96vh" überall
 *  - alleluia: keine Duration/Key/Difficulty-Felder
 *  - choir: Title+Composer in einer Reihe; Voicing+RehearsalsNeeded in einer Reihe;
 *           Behavior archive-liturgical-year statt archive-tags
 *  - hymn: kein Archive-Feld (hasArchive), keine Liturgical-Use-Tags (hasTags/archive-tags),
 *          Notenspalte (Melodie) statt Melody-Preview-Feld, OrganWorks mit position "after-editions"
 *  - organ-plus existiert (name/categoryId korrekt)
 *  - arrangements-JSON gelöscht
 *
 * Aufruf: node scripts/tests/test-archive-layouts.mjs
 */
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const layoutsDir = join(dirname(fileURLToPath(import.meta.url)), '../../layouts');

let pass = 0, fail = 0;
const check = (name, cond, detail = '') => {
    if (cond) { pass++; console.log(`  ✓ ${name}`); }
    else { fail++; console.log(`  ✗ ${name}${detail ? ' — ' + detail : ''}`); }
};

const behaviorNames = l => (l.behaviors || []).map(b => typeof b === 'string' ? b : b.name);
const fieldsOf = l => (l.sections || []).flatMap(s => s.fields || []);

console.log('── Parsing + Sizing ──');
const files = readdirSync(layoutsDir).filter(f => /^archive-.*\.json$/.test(f));
const layouts = {};
for (const f of files) {
    let l = null;
    try { l = JSON.parse(readFileSync(join(layoutsDir, f), 'utf8')); } catch (e) { /* noop */ }
    check(`${f} parses`, l !== null);
    if (!l) continue;
    layouts[l.name] = l;
    check(`${f} modalWidth == 1100px`, l.modalWidth === '1100px', `is ${l.modalWidth}`);
    check(`${f} modalMaxHeight == 96vh`, l.modalMaxHeight === '96vh', `is ${l.modalMaxHeight}`);
}

console.log('── Alleluia ──');
const alleluia = layouts['archive-alleluia'];
check('archive-alleluia geladen', !!alleluia);
if (alleluia) {
    const types = fieldsOf(alleluia).map(f => f.type);
    const ids = fieldsOf(alleluia).map(f => f.id);
    check('keine Duration', !types.includes('archive-duration') && !ids.includes('Duration'));
    check('keine Key', !types.includes('archive-key') && !ids.includes('Key'));
    check('keine Difficulty', !types.includes('archive-difficulty') && !ids.includes('Difficulty'));
}

console.log('── Choir ──');
const choir = layouts['archive-choir'];
check('archive-choir geladen', !!choir);
if (choir) {
    const f = fieldsOf(choir);
    const title = f.find(x => x.id === 'Title');
    const comp = f.find(x => x.id === 'ComposerID');
    check('Title + Composer side-by-side (gleiche Reihe, 2 Spalten)',
        title && comp && title.row === comp.row && title.rowColumns === 2 && comp.rowColumns === 2);
    const divider = f.find(x => x.type === 'archive-divider' && /music detail/i.test(x.label || ''));
    check('Music-Details-Divider vorhanden + volle Breite', !!divider && divider.rowColumns === 1);
    // Seit 21.09.2026 steht das Opus-Feld (volle Breite) zwischen Title/Composer und dem Divider.
    const opusF = f.find(x => x.type === 'archive-opus');
    check('Opus-Feld direkt unter Title/Composer-Reihe', !!opusF && !!title && opusF.row === title.row + 1);
    check('Divider direkt unter der Opus-Reihe', !!divider && !!opusF && divider.row === opusF.row + 1);
    const voicing = f.find(x => x.type === 'archive-instrumentation');
    const reh = f.find(x => x.type === 'archive-rehearsals-needed');
    check('Instrumentation-Feld vorhanden (dbKey Voicing)', !!voicing && voicing.dbKey === 'Voicing');
    check('Rehearsals-Needed-Feld vorhanden (dbKey RehearsalsNeeded)', !!reh && reh.dbKey === 'RehearsalsNeeded');
    check('Instrumentation + Rehearsals side-by-side', !!voicing && !!reh && voicing.row === reh.row && voicing.rowColumns === 2);
    const b = behaviorNames(choir);
    // Editierbares Liturgical-Year-Feld wurde entfernt; stattdessen read-only
    // "Assigned Sundays" (archive-liturgical-occasions).
    check('Behavior archive-liturgical-occasions aktiv', b.includes('archive-liturgical-occasions'));
    check('kein archive-liturgical-year mehr', !b.includes('archive-liturgical-year'));
    check('kein archive-tags mehr', !b.includes('archive-tags') && choir.hasTags === false);
}

console.log('── Hymn ──');
const hymn = layouts['archive-hymn'];
check('archive-hymn geladen', !!hymn);
if (hymn) {
    const b = behaviorNames(hymn);
    check('kein Archive-Feld (hasArchive)', !hymn.hasArchive);
    check('kein archive-archived-Behavior', !b.includes('archive-archived'));
    check('keine Liturgical-Use-Tags (hasTags false)', hymn.hasTags === false);
    check('kein archive-tags-Behavior', !b.includes('archive-tags'));
    const f = fieldsOf(hymn);
    // Seit 21.09.2026 zeigt die Notenspalte (archive-pdf-preview, target column) die Melodie —
    // das alte Melody-Preview-Feld ist entfernt.
    check('kein Melody-Preview-Feld mehr', !f.some(x => x.type === 'archive-melody-preview'));
    const prev = (hymn.behaviors || []).find(x => (typeof x === 'string' ? x : x.name) === 'archive-pdf-preview');
    check('Notenspalte mit Melodie zuerst', !!prev && hymn.previewColumn === true
        && prev.params?.target === 'column' && prev.params?.fileTypes?.[0] === 'Melody');
    const ow = f.find(x => x.type === 'archive-tune-organ-works');
    check('OrganWorks-Feld vorhanden', !!ow);
    check('OrganWorks position "after-editions" (unter Hymnal-Editions-Liste)', ow?.position === 'after-editions');
    check('OrganWorks-Titel exakt "Organ Works on this Tune"', ow?.label === 'Organ Works on this Tune');
}

console.log('── Psalm ──');
const psalm = layouts['archive-psalm'];
check('archive-psalm geladen', !!psalm);
if (psalm) {
    const jk = fieldsOf(psalm).find(x => x.id === 'Jahreskreis');
    check('Jahreskreis-Feld als "Lectionary Cycle" gelabelt', jk?.label === 'Lectionary Cycle');
    check('Behavior archive-verses-extract aktiv', behaviorNames(psalm).includes('archive-verses-extract'));
}

console.log('── Organ + / Arrangements ──');
const op = layouts['archive-organ-plus'];
check('archive-organ-plus.json existiert', !!op);
if (op) {
    check('name == archive-organ-plus', op.name === 'archive-organ-plus');
    check('categoryId == 13', op.categoryId === 13);
    check('badge == "Organ +"', op.badge === 'Organ +');
}
check('archive-arrangements.json gelöscht', !existsSync(join(layoutsDir, 'archive-arrangements.json')));

console.log('\n──────────────────────────────');
console.log(`PASS: ${pass}   FAIL: ${fail}`);
process.exit(fail === 0 ? 0 : 1);
