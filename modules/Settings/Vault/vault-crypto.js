/**
 * modules/Settings/Vault/vault-crypto.js — Verschlüsselung des Passwort-Tresors, NUR im Browser (WebCrypto).
 * Der Server (api/vault.php) sieht nie Klartext, Tresor-Passwort, Wiederherstellungsschlüssel oder Tresorschlüssel.
 *
 *   Mitglied        ECDH P-256. Privater Schlüssel (pkcs8) AES-256-GCM-verschlüsselt
 *                   a) unter PBKDF2-SHA256(Tresor-Passwort, 16 B Salz, 600 000 Runden)
 *                   b) unter dem Wiederherstellungsschlüssel (32 Zufallsbytes, als 13 Vierergruppen Base32)
 *   Tresorschlüssel 32 Zufallsbytes (AES-256-GCM), je Mitglied ECIES-eingewickelt:
 *                   ECDH(Einweg-Schlüssel, öffentlicher Schlüssel des Mitglieds) → HKDF-SHA256 → AES-256-GCM
 *   Einträge        JSON {title, username, password, url, notes} mit dem Tresorschlüssel, AES-256-GCM, 12 B IV.
 * Jede Verschlüsselung trägt eine eigene „additional data“-Kennung, damit Chiffrate nicht vertauschbar sind.
 */
const enc = new TextEncoder();
const dec = new TextDecoder();
const S = crypto.subtle;
export const PBKDF2_ITER = 600000;
const AAD_PRIV = 'olqa-vault-priv-v1', AAD_KEY = 'olqa-vault-key-v1', AAD_ITEM = 'olqa-vault-item-v1';

export function b64(buf) {
    const a = new Uint8Array(buf); let s = '';
    for (let i = 0; i < a.length; i += 0x8000) s += String.fromCharCode(...a.subarray(i, i + 0x8000));
    return btoa(s);
}
export const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
export const b64url = (buf) => b64(buf).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
export const unb64url = (s) => unb64(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4));

const B32 = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';   // ohne I, O, 0, 1
function base32(bytes) {
    let bits = 0, val = 0, out = '';
    for (const b of bytes) { val = (val << 8) | b; bits += 8; while (bits >= 5) { out += B32[(val >>> (bits - 5)) & 31]; bits -= 5; } }
    if (bits > 0) out += B32[(val << (5 - bits)) & 31];
    return out;
}
function unbase32(text) {
    const clean = text.toUpperCase().replace(/[^A-Z0-9]/g, '');
    let bits = 0, val = 0; const out = [];
    for (const ch of clean) {
        const i = B32.indexOf(ch); if (i < 0) throw new Error('The recovery key contains an invalid character.');
        val = (val << 5) | i; bits += 5;
        if (bits >= 8) { out.push((val >>> (bits - 8)) & 255); bits -= 8; }
    }
    return new Uint8Array(out);
}
const groups = (s) => s.match(/.{1,4}/g).join('-');

async function gcm(key, data, aad) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = await S.encrypt({ name: 'AES-GCM', iv, additionalData: enc.encode(aad) }, key, data);
    return { iv: b64(iv), ct: b64(ct) };
}
async function ungcm(key, box, aad) {
    return new Uint8Array(await S.decrypt({ name: 'AES-GCM', iv: unb64(box.iv), additionalData: enc.encode(aad) }, key, unb64(box.ct)));
}
async function passwordKey(password, salt, iter) {
    const base = await S.importKey('raw', enc.encode(password.normalize('NFC')), 'PBKDF2', false, ['deriveKey']);
    return S.deriveKey({ name: 'PBKDF2', salt, iterations: iter, hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}
const rawAes = (raw) => S.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
const importPriv = (pkcs8) => S.importKey('pkcs8', pkcs8, { name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits']);
const importPub = (jwk) => S.importKey('jwk', { kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y, ext: true }, { name: 'ECDH', namedCurve: 'P-256' }, true, []);
async function sharedKey(priv, pub) {
    const bits = await S.deriveBits({ name: 'ECDH', public: pub }, priv, 256);
    const hk = await S.importKey('raw', bits, 'HKDF', false, ['deriveKey']);
    return S.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(32), info: enc.encode(AAD_KEY) }, hk, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

async function wrapPrivWithPassword(pkcs8, password) {
    const salt = crypto.getRandomValues(new Uint8Array(16));
    return { v: 1, salt: b64(salt), iter: PBKDF2_ITER, ...(await gcm(await passwordKey(password, salt, PBKDF2_ITER), pkcs8, AAD_PRIV)) };
}

/** Neues Mitglied: Schlüsselpaar, beide Einwicklungen, Wiederherstellungsschlüssel (nur zum Anzeigen). */
export async function createMember(password) {
    const kp = await S.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
    const jwk = await S.exportKey('jwk', kp.publicKey);
    const pkcs8 = new Uint8Array(await S.exportKey('pkcs8', kp.privateKey));
    const rec = crypto.getRandomValues(new Uint8Array(32));
    const out = {
        publicKey: { kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y },
        privWrapPw: await wrapPrivWithPassword(pkcs8, password),
        privWrapRec: { v: 1, ...(await gcm(await rawAes(rec), pkcs8, AAD_PRIV)) },
        recoveryCode: groups(base32(rec)),
        privateKey: await importPriv(pkcs8),
    };
    pkcs8.fill(0); rec.fill(0);
    return out;
}

/** Privater Schlüssel aus dem Tresor-Passwort; Fehler = falsches Passwort. */
export async function openPrivWithPassword(privWrapPw, password) {
    const w = typeof privWrapPw === 'string' ? JSON.parse(privWrapPw) : privWrapPw;
    let pkcs8;
    try { pkcs8 = await ungcm(await passwordKey(password, unb64(w.salt), w.iter), w, AAD_PRIV); }
    catch { throw new Error('Wrong vault password.'); }
    const key = await importPriv(pkcs8); pkcs8.fill(0); return key;
}

/** Wiederherstellung: privater Schlüssel aus dem Wiederherstellungsschlüssel, neu unter neuem Passwort eingewickelt. */
export async function recoverWithCode(privWrapRec, code, newPassword) {
    const w = typeof privWrapRec === 'string' ? JSON.parse(privWrapRec) : privWrapRec;
    const raw = unbase32(code);
    if (raw.length !== 32) throw new Error('The recovery key is incomplete.');
    let pkcs8;
    try { pkcs8 = await ungcm(await rawAes(raw), w, AAD_PRIV); } catch { throw new Error('That recovery key does not fit.'); }
    finally { raw.fill(0); }
    const privWrapPw = await wrapPrivWithPassword(pkcs8, newPassword);
    const privateKey = await importPriv(pkcs8); pkcs8.fill(0);
    return { privWrapPw, privateKey };
}

/** Tresor-Passwort wechseln (altes Passwort nötig). */
export async function rewrapPassword(privWrapPw, oldPassword, newPassword) {
    const w = typeof privWrapPw === 'string' ? JSON.parse(privWrapPw) : privWrapPw;
    let pkcs8;
    try { pkcs8 = await ungcm(await passwordKey(oldPassword, unb64(w.salt), w.iter), w, AAD_PRIV); }
    catch { throw new Error('The current vault password is wrong.'); }
    const out = await wrapPrivWithPassword(pkcs8, newPassword); pkcs8.fill(0); return out;
}

/** Neuer Tresorschlüssel (roh, 32 Byte). */
export const newVaultKey = () => crypto.getRandomValues(new Uint8Array(32));

/** Tresorschlüssel für ein Mitglied einwickeln (ECIES mit Einweg-Schlüssel). */
export async function wrapVaultKeyFor(vaultKeyRaw, publicKeyJwk) {
    const pubJwk = typeof publicKeyJwk === 'string' ? JSON.parse(publicKeyJwk) : publicKeyJwk;
    const eph = await S.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
    const epk = await S.exportKey('jwk', eph.publicKey);
    const k = await sharedKey(eph.privateKey, await importPub(pubJwk));
    return { v: 1, epk: { kty: 'EC', crv: 'P-256', x: epk.x, y: epk.y }, ...(await gcm(k, vaultKeyRaw, AAD_KEY)) };
}

/** Tresorschlüssel mit dem eigenen privaten Schlüssel auspacken → { raw, key }. */
export async function openVaultKey(wrapped, privateKey) {
    const w = typeof wrapped === 'string' ? JSON.parse(wrapped) : wrapped;
    const k = await sharedKey(privateKey, await importPub(w.epk));
    const raw = await ungcm(k, w, AAD_KEY);
    return { raw, key: await rawAes(raw) };
}

export async function encryptItem(vaultKey, item) {
    const box = await gcm(vaultKey, enc.encode(JSON.stringify(item)), AAD_ITEM);
    return { iv: box.iv, ct: box.ct };
}
export async function decryptItem(vaultKey, iv, ct) {
    return JSON.parse(dec.decode(await ungcm(vaultKey, { iv, ct }, AAD_ITEM)));
}

/** Kurzer Fingerabdruck eines öffentlichen Schlüssels (zum Abgleichen beim Freischalten). */
export async function fingerprint(publicKeyJwk) {
    const j = typeof publicKeyJwk === 'string' ? JSON.parse(publicKeyJwk) : publicKeyJwk;
    const h = new Uint8Array(await S.digest('SHA-256', enc.encode(`${j.crv}|${j.x}|${j.y}`)));
    return groups(base32(h.subarray(0, 10)));
}

/** Zufallspasswort ohne Verwechsler. */
export function generatePassword(len = 20) {
    const abc = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!#$%&*+-=?@_';
    const out = []; const buf = new Uint32Array(len * 2);
    while (out.length < len) {
        crypto.getRandomValues(buf);
        for (const v of buf) { if (v < Math.floor(0x100000000 / abc.length) * abc.length) out.push(abc[v % abc.length]); if (out.length === len) break; }
    }
    return out.join('');
}
