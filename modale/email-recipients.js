/**
 * /modale/email-recipients.js — Empfänger-Regeln des Email-Dialogs (To / Cc / Bcc), ohne DOM,
 * damit per node testbar: scripts/tests/test-email-recipients.mjs
 *
 * lists = { to: [], cc: [], bcc: [] } mit Einträgen { name, email }. Jede Adresse steht nur in
 * EINEM Feld (Groß-/Kleinschreibung egal) — Bcc bleibt so für die anderen unsichtbar.
 */

export const RECIPIENT_FIELDS = ['to', 'cc', 'bcc'];

/*
 * Schlichte Adresse, strenger als der Server (api/mail-send-policy.php mailSendRecipientLists:
 * FILTER_VALIDATE_EMAIL, druckbares ASCII, keine Anführungszeichen) — was hier durchgeht, nimmt
 * der Server auch an, sonst meldet er 400. Längen wie FILTER_VALIDATE_EMAIL: gesamt ≤ 254,
 * lokaler Teil ≤ 64, jedes Domain-Label ≤ 63. Gemeinsame Testfälle mit dem Server:
 * scripts/tests/fixtures/email-addresses.json
 */
const ATOM = "[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+";
const TLD = '(?:[A-Za-z]{2,}|xn--[A-Za-z0-9-]*[A-Za-z0-9])';   // auch Punycode (IDN), z. B. .xn--p1ai
const EMAIL_RE = new RegExp(`^${ATOM}(?:\\.${ATOM})*@(?:[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?\\.)+${TLD}$`);

export function isEmailLike(text) {
    const s = String(text);
    if (s.length > 254 || !EMAIL_RE.test(s)) return false;
    const [local, domain] = s.split('@');
    return local.length <= 64 && domain.split('.').every(label => label.length <= 63);
}

/*
 * Getippten/eingefügten Text in Adressen zerlegen: Komma, Semikolon, Zeilenumbruch, Leerzeichen.
 * Aus Mailprogrammen kopiertes „Anna Smith <a@x.org>" zählt als die Adresse in den Klammern.
 */
export function splitAddresses(text) {
    const parts = [];
    // Anzeigenamen in Anführungszeichen („"Smith, Anna" <a@x.org>") zuerst weg — sie können Kommas enthalten
    for (const chunk of String(text).replace(/"[^"]*"/g, ' ').split(/[,;\r\n]+/)) {
        const bracketed = chunk.match(/<([^<>]*)>/);
        if (bracketed) parts.push(bracketed[1].trim());
        else parts.push(...chunk.split(/\s+/));
    }
    const clean = parts.filter(Boolean);
    return { valid: clean.filter(isEmailLike), invalid: clean.filter(p => !isEmailLike(p)) };
}

export function fieldEmails(lists, field) {
    return new Set(lists[field].map(r => r.email.toLowerCase()));
}

/**
 * Adresse in ein Feld setzen (verändert lists). Steht sie schon in einem anderen Feld, wandert
 * der Eintrag (Name + Schreibweise) hierher. → 'added' | 'moved' | false (schon in diesem Feld)
 */
export function placeRecipient(lists, email, name, field) {
    const key = email.toLowerCase();
    if (fieldEmails(lists, field).has(key)) return false;
    let moved = false;
    for (const f of RECIPIENT_FIELDS) {
        const match = lists[f].filter(r => r.email.toLowerCase() === key);
        if (!match.length) continue;
        if (!moved) ({ name, email } = match[0]);
        lists[f] = lists[f].filter(r => r.email.toLowerCase() !== key);   // auch doppelte Einträge
        moved = true;
    }
    lists[field].push({ name: name || email, email });
    return moved ? 'moved' : 'added';
}

/**
 * Mehrere Personen ({ name, email }) in ein Feld setzen (Gruppen). Gespeicherte Adressen, die
 * der Server ablehnen würde, bleiben draußen (sonst scheiterte die ganze Mail mit 400). Eine
 * Gruppe holt niemanden aus dem Bcc in To/Cc — sonst würde eine verborgene Adresse durch einen
 * Gruppen-Klick sichtbar; einzeln verschieben geht weiter (placeRecipient).
 * → { added, moved, skipped, keptInBcc }
 */
export function placeRecipients(lists, people, field) {
    let added = 0, moved = 0, skipped = 0, keptInBcc = 0;
    const inBcc = field === 'bcc' ? new Set() : fieldEmails(lists, 'bcc');
    for (const p of people) {
        const email = String(p.email || '').trim();
        if (!isEmailLike(email)) { skipped++; continue; }
        if (inBcc.has(email.toLowerCase())) { keptInBcc++; continue; }
        const res = placeRecipient(lists, email, p.name, field);
        if (res) added++;
        if (res === 'moved') moved++;
    }
    return { added, moved, skipped, keptInBcc };
}

/** Empfänger-Felder des mail-send-Payloads (werden zuletzt gesetzt, customData überschreibt sie nie). */
export function recipientPayload(lists) {
    const to = lists.to.map(r => r.email);
    return {
        kantorEmails: to,
        kantorEmail: to.join(','),   // Fallback als String
        ccEmails: lists.cc.map(r => r.email),
        bccEmails: lists.bcc.map(r => r.email),
    };
}

/** Vor dem Senden: Grund, warum nicht gesendet werden kann — oder null. */
export function sendBlocker(lists) {
    if (RECIPIENT_FIELDS.every(f => lists[f].length === 0)) return 'Please add at least one recipient';
    const badTo = lists.to.filter(r => !isEmailLike(r.email));
    if (badTo.length && badTo.length === lists.to.length) {
        return `Remove the invalid address from To: ${badTo.map(r => r.email).join(', ')}`;
    }
    return null;
}
