/**
 * scripts/tests/test-service-layout-columns.mjs
 * Every key a service form (layouts/*.json, without the archive forms) saves under must be a
 * column of Dienste in data/schema.sql. db-proxy drops a field without a column silently, so a
 * form field ahead of the schema loses what is entered there.
 *
 * The keys per field type follow the save path in src/core/ModalLayoutRenderer.js
 * (collecting `fields[...]` for a service). A field type this test does not know fails it,
 * so a new type has to be classified here.
 *
 * This reads data/schema.sql only. A running installation gets its columns from migrations/,
 * so a new column needs both.
 *
 * Run: node scripts/tests/test-service-layout-columns.mjs
 */

import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

const schema = readFileSync(resolve(root, 'data/schema.sql'), 'utf8');
const start = schema.indexOf('CREATE TABLE `Dienste`');
assert.ok(start >= 0, 'Dienste found in data/schema.sql');
const block = schema.slice(start, schema.indexOf('ENGINE=', start));
const columns = new Set([...block.matchAll(/^\s*`([^`]+)` /gm)].map(m => m[1]));
assert.ok(columns.size > 100, 'Dienste columns parsed');

// Field types that save nothing to Dienste.
const NOT_SAVED = new Set(['spacer', 'divider', 'behavior-button', 'readonly', 'occasion-note', 'occasion-file']);
// Field types that save one value under dbKey (or the field id without one).
const SINGLE_KEY = new Set(['music-select', 'checkbox', 'text', 'textarea', 'select', 'time']);

/** The Dienste keys one form field saves under, or null for a type this test does not know. */
function saveKeys(field) {
    if (NOT_SAVED.has(field.type)) return [];
    if (field.type === 'time-pair') {
        return [field.dbKeyVon || `ChoirVon${field.pairIndex}`, field.dbKeyBis || `ChoirBis${field.pairIndex}`];
    }
    if (field.type === 'dismissal') {
        return field.dismissalKind === 'ocia'
            ? ['OCIADismissal', 'OCIADismissalWorkID']
            : ['ChildrenDismissal', 'ChildrenDismissalWorkID'];
    }
    if (SINGLE_KEY.has(field.type)) {
        // Without a dbKey the renderer falls back to the music field registry and then the field
        // id. Service forms always name the column, and the check below keeps it that way.
        const keys = [field.dbKey || field.id];
        if (field.type === 'music-select' && field.freeTextDbKey) keys.push(field.freeTextDbKey);
        return keys;
    }
    return null;
}

/** All form fields of a layout: the entries of every `fields` array, wherever it is nested. */
function formFields(node, out = []) {
    if (Array.isArray(node)) node.forEach(n => formFields(n, out));
    else if (node && typeof node === 'object') {
        for (const [key, value] of Object.entries(node)) {
            if (key === 'fields' && Array.isArray(value)) out.push(...value.filter(f => f && typeof f === 'object'));
            formFields(value, out);
        }
    }
    return out;
}

// Archive forms ("mode": "archive") save to Works, not to Dienste.
const layouts = readdirSync(resolve(root, 'layouts')).filter(f => f.endsWith('.json'))
    .map(file => ({ file, layout: JSON.parse(readFileSync(resolve(root, 'layouts', file), 'utf8')) }))
    .filter(l => l.layout.mode !== 'archive')
    .sort((a, b) => a.file.localeCompare(b.file));
// Pinned, so a form that drops out of the check (or a new one) is noticed here.
assert.deepEqual(layouts.map(l => l.file), [
    'choir.json', 'concert.json', 'funeral.json', 'lauds.json', 'lessons_carols.json', 'mass.json', 'remembrance.json', 'schoolservice.json',
    'station_of_the_cross.json', 'tenebrae.json', 'vesper.json', 'wedding.json',
], 'service layouts');

let checked = 0;
const missing = [];
const unknownTypes = [];
const noDbKey = [];
for (const { file, layout } of layouts) {
    const fields = formFields(layout);
    assert.ok(fields.length > 0, `${file} has fields`);
    for (const field of fields) {
        const keys = saveKeys(field);
        if (keys === null) { unknownTypes.push(`${file}: ${field.id} (${field.type})`); continue; }
        if (SINGLE_KEY.has(field.type) && !field.dbKey) noDbKey.push(`${file}: ${field.id} (${field.type})`);
        for (const key of keys) {
            checked++;
            if (!columns.has(key)) missing.push(`${file}: ${key} (${field.type})`);
        }
    }
}

assert.deepEqual(unknownTypes, [], 'field types this test does not know (add them to saveKeys)');
assert.deepEqual(noDbKey, [], 'saved fields without an explicit dbKey');
assert.ok(checked > 100, 'keys checked');
assert.deepEqual(missing, [], 'form fields without a Dienste column');
console.log(`  ok - ${checked} keys saved by ${layouts.length} service forms have a Dienste column`);
