/**
 * scripts/tests/test-email-recipients.mjs
 * Unit-Tests fuer /modale/email-recipients.js (To/Cc/Bcc-Regeln des Email-Dialogs, ohne DOM).
 * Die Adressen, die isEmailLike annimmt, muss auch der Server annehmen (mailSendRecipientLists,
 * test-mail-send-policy.php) — sonst fielen Cc/Bcc-Empfaenger mit 400 durch.
 *
 * Run: node scripts/tests/test-email-recipients.mjs
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, resolve } from 'node:path';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const { isEmailLike, splitAddresses, placeRecipient, placeRecipients, fieldEmails, recipientPayload, sendBlocker } =
    await import(pathToFileURL(resolve(root, 'modale/email-recipients.js')).href);
const addresses = JSON.parse(readFileSync(resolve(root, 'scripts/tests/fixtures/email-addresses.json'), 'utf8'));

let passed = 0, failed = 0;
function check(name, fn) {
    try { fn(); passed++; console.log(`  ok - ${name}`); }
    catch (e) { failed++; console.log(`  FAIL - ${name}: ${e.message}`); }
}
const lists = (to = [], cc = [], bcc = []) => ({ to, cc, bcc });
const p = (email, name = email) => ({ name, email });
const emails = (l) => ({ to: l.to.map(r => r.email), cc: l.cc.map(r => r.email), bcc: l.bcc.map(r => r.email) });

// ── isEmailLike (gemeinsame Faelle mit test-mail-send-policy.php) ──
check('gueltige Adressen (fixtures/email-addresses.json)', () => {
    for (const e of addresses.valid) assert.ok(isEmailLike(e), e);
});
check('ungueltige Adressen, inkl. Laengen (fixtures/email-addresses.json)', () => {
    for (const e of [...addresses.invalid, ...addresses.server_only]) assert.ok(!isEmailLike(e), e);
});

// ── splitAddresses ──
check('eingefuegte Liste: Komma, Semikolon, Leerzeichen, Zeilenumbruch', () => {
    assert.deepEqual(splitAddresses('a@parish.org, b@parish.org;c@parish.org\nd@parish.org  '),
        { valid: ['a@parish.org', 'b@parish.org', 'c@parish.org', 'd@parish.org'], invalid: [] });
});
check('gemischt gueltig/ungueltig', () => {
    assert.deepEqual(splitAddresses('a@parish.org, nope; b@parish'), { valid: ['a@parish.org'], invalid: ['nope', 'b@parish'] });
});
check('leer', () => assert.deepEqual(splitAddresses('  ,; '), { valid: [], invalid: [] }));
check('aus Mailprogramm kopiert: Name <Adresse>, auch mit Komma im Namen', () => {
    assert.deepEqual(splitAddresses('Anna Smith <a@parish.org>; b@parish.org, "Bass, Ben" <c@parish.org>\nDan <nope>'),
        { valid: ['a@parish.org', 'b@parish.org', 'c@parish.org'], invalid: ['nope'] });
});

// ── placeRecipient ──
check('neu hinzufuegen', () => {
    const l = lists();
    assert.equal(placeRecipient(l, 'a@parish.org', 'Anna', 'bcc'), 'added');
    assert.deepEqual(l.bcc, [p('a@parish.org', 'Anna')]);
});
check('schon im selben Feld (Case egal) → false, nichts doppelt', () => {
    const l = lists([p('A@Parish.org', 'Anna')]);
    assert.equal(placeRecipient(l, 'a@parish.org', 'x', 'to'), false);
    assert.equal(l.to.length, 1);
});
check('aus To ins Bcc verschieben, Name bleibt, genau eine Kopie', () => {
    const l = lists([p('a@parish.org', 'Anna'), p('d@parish.org', 'Dan')]);
    assert.equal(placeRecipient(l, 'A@parish.org', 'A@parish.org', 'bcc'), 'moved');
    assert.deepEqual(emails(l), { to: ['d@parish.org'], cc: [], bcc: ['a@parish.org'] });
    assert.equal(l.bcc[0].name, 'Anna');
});
check('doppelte Eintraege (auch Schreibweise) wandern alle, genau eine Kopie bleibt', () => {
    const l = lists([p('a@parish.org', 'Anna'), p('A@PARISH.ORG', 'Anna 2'), p('d@parish.org')], [p('a@Parish.org')]);
    assert.equal(placeRecipient(l, 'a@parish.org', 'x', 'bcc'), 'moved');
    assert.deepEqual(emails(l), { to: ['d@parish.org'], cc: [], bcc: ['a@parish.org'] });
    assert.equal(l.bcc[0].name, 'Anna');
});
check('ohne Namen → Adresse als Name', () => {
    const l = lists();
    placeRecipient(l, 'a@parish.org', '', 'cc');
    assert.equal(l.cc[0].name, 'a@parish.org');
});
check('fieldEmails nur fuer das Feld', () => {
    const l = lists([p('a@parish.org')], [], [p('B@parish.org')]);
    assert.deepEqual([...fieldEmails(l, 'bcc')], ['b@parish.org']);
});

// ── placeRecipients (Gruppen) ──
check('vorbefuellte Gruppe im To → Gruppe ins Bcc: alle wandern', () => {
    const l = lists([p('a@parish.org', 'Anna'), p('b@parish.org', 'Ben'), p('d@parish.org', 'Dan')]);
    const r = placeRecipients(l, [p('a@parish.org'), p('b@parish.org'), p('c@parish.org')], 'bcc');
    assert.deepEqual(r, { added: 3, moved: 2, skipped: 0, keptInBcc: 0 });
    assert.deepEqual(emails(l), { to: ['d@parish.org'], cc: [], bcc: ['a@parish.org', 'b@parish.org', 'c@parish.org'] });
});
check('Gruppe schon komplett im Feld → nichts', () => {
    const l = lists([], [], [p('a@parish.org')]);
    assert.deepEqual(placeRecipients(l, [p('a@parish.org')], 'bcc'), { added: 0, moved: 0, skipped: 0, keptInBcc: 0 });
});
check('Gruppe mit kaputter gespeicherter Adresse: uebersprungen statt ganze Mail 400', () => {
    const l = lists();
    const r = placeRecipients(l, [p(' a@parish.org '), p('kaputt'), p('b@parish.org, c@parish.org'), p('')], 'bcc');
    assert.deepEqual(r, { added: 1, moved: 0, skipped: 3, keptInBcc: 0 });
    assert.deepEqual(emails(l).bcc, ['a@parish.org']);
});
check('Gruppe ins To holt niemanden aus dem Bcc', () => {
    const l = lists([p('d@parish.org')], [p('c@parish.org')], [p('a@parish.org', 'Anna')]);
    const r = placeRecipients(l, [p('A@parish.org'), p('b@parish.org'), p('c@parish.org')], 'to');
    assert.deepEqual(r, { added: 2, moved: 1, skipped: 0, keptInBcc: 1 });
    assert.deepEqual(emails(l), { to: ['d@parish.org', 'b@parish.org', 'c@parish.org'], cc: [], bcc: ['a@parish.org'] });
});
check('einzeln verschieben aus dem Bcc geht weiter', () => {
    const l = lists([], [], [p('a@parish.org')]);
    assert.equal(placeRecipient(l, 'a@parish.org', 'Anna', 'to'), 'moved');
    assert.deepEqual(emails(l), { to: ['a@parish.org'], cc: [], bcc: [] });
});

// ── Payload und Senden ──
check('recipientPayload: Felder des Dialogs', () => {
    assert.deepEqual(recipientPayload(lists([], [p('c@parish.org')], [p('a@parish.org'), p('b@parish.org')])),
        { kantorEmails: [], kantorEmail: '', ccEmails: ['c@parish.org'], bccEmails: ['a@parish.org', 'b@parish.org'] });
    assert.equal(recipientPayload(lists([p('a@parish.org'), p('d@parish.org')])).kantorEmail, 'a@parish.org,d@parish.org');
});
check('recipientPayload zuletzt: customData ueberschreibt keine Empfaenger', () => {
    const payload = { StatusHook: 'x', kantorEmails: ['evil@x.org'], bccEmails: ['evil@x.org'], pdfUrl: 'u' };
    Object.assign(payload, recipientPayload(lists([p('a@parish.org')])));
    assert.deepEqual([payload.kantorEmails, payload.bccEmails, payload.pdfUrl], [['a@parish.org'], [], 'u']);
});
check('sendBlocker', () => {
    assert.equal(sendBlocker(lists()), 'Please add at least one recipient');
    assert.equal(sendBlocker(lists([], [], [p('a@parish.org')])), null);                       // nur Bcc → Absender ins To
    assert.equal(sendBlocker(lists([p('kaputt')], [], [p('a@parish.org')])), 'Remove the invalid address from To: kaputt');
    assert.equal(sendBlocker(lists([p('kaputt'), p('d@parish.org')])), null);                  // gueltiges To daneben
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
