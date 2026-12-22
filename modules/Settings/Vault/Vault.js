/**
 * /modules/Settings/Vault/Vault.js — Passwort-Tresor (15.12.2026, Konzept der Show-Verwaltung).
 *
 * Ablauf: 1) zweite Stufe einrichten (Passkey / Code-App, Ersatzcodes) → 2) Tresor-Passwort wählen,
 * Wiederherstellungsschlüssel sichern → 3) Owner legt den Tresor an bzw. gibt freigeschalteten Personen den Schlüssel
 * → 4) Entsperren: zweite Stufe bestätigen + Tresor-Passwort. Klartext existiert nur hier im Speicher;
 * „Lock“, 10 Minuten ohne Bedienung oder Verlassen der Seite löschen ihn.
 * Server: api/vault.php. Krypto: vault-crypto.js.
 */
import { notify } from '/src/core/notifications.js';
import { escapeHtml } from '/src/core/utils.js';
import { confirm } from '/src/core/confirmDialog.js';
import * as vc from './vault-crypto.js';

const API = '/api/vault.php';
const IDLE_MS = 10 * 60 * 1000;
const esc = (v) => escapeHtml(v == null ? '' : String(v));

const S = {
    root: null, status: null, q: '',
    priv: null, vkRaw: null, vk: null,     // nur im Speicher
    items: [], editing: null, reveal: new Set(), view: 'list',
    idleTimer: null, tick: null, lastAct: 0,
};

async function get(action, qs = '') {
    const r = await fetch(`${API}?action=${action}${qs}`, { credentials: 'same-origin', cache: 'no-store' });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) { const e = new Error(d.error || `HTTP ${r.status}`); e.data = d; e.status = r.status; throw e; }
    return d;
}
async function post(action, body = {}) {
    const r = await fetch(API, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action, ...body }) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) { const e = new Error(d.error || `HTTP ${r.status}`); e.data = d; e.status = r.status; throw e; }
    return d;
}

// ============================================================ Sperren / Leerlauf
function wipe() {
    S.priv = null; S.vk = null;
    if (S.vkRaw) S.vkRaw.fill(0);
    S.vkRaw = null; S.items = []; S.editing = null; S.reveal.clear(); S.view = 'list';
}
async function lock(msg) {
    wipe();
    try { await post('lock'); } catch { /* egal */ }
    if (msg) notify.info(msg);
    if (S.root?.isConnected) await refresh();
}
function touch() {
    S.lastAct = Date.now();
    clearTimeout(S.idleTimer);
    if (S.vk) S.idleTimer = setTimeout(() => lock('Vault locked after 10 minutes without activity.'), IDLE_MS);
}

// ============================================================ Seite
export default async function init() {
    const root = document.getElementById('vault-module');
    if (!root) return;
    S.root = root;
    wipe();
    const $ = (id) => root.querySelector(id);
    $('#vSearch').addEventListener('input', (e) => { S.q = e.target.value.trim().toLowerCase(); renderList(); });
    $('#vLock').addEventListener('click', () => lock('Vault locked.'));
    $('#vAdd').addEventListener('click', () => { S.editing = { title: '', username: '', password: '', url: '', notes: '' }; S.view = 'edit'; render(); });
    $('#vSecurity').addEventListener('click', () => { S.view = S.view === 'security' ? 'list' : 'security'; render(); });
    $('#vAccess').addEventListener('click', () => { S.view = S.view === 'access' ? 'list' : 'access'; render(); });
    ['click', 'keydown', 'input'].forEach((ev) => root.addEventListener(ev, touch, { passive: true }));
    // Seite verlassen → sperren
    const onLeave = () => { if (!S.root?.isConnected || !location.hash.includes('Vault')) { window.removeEventListener('hashchange', onLeave); clearInterval(S.tick); if (S.vk) lock(); else wipe(); } };
    window.addEventListener('hashchange', onLeave);
    clearInterval(S.tick);
    S.tick = setInterval(() => { if (!S.root?.isConnected) { clearInterval(S.tick); wipe(); } }, 5000);
    await refresh();
}

async function refresh() {
    try { S.status = await get('status'); }
    catch (e) { S.root.querySelector('#vMain').innerHTML = `<div class="v-empty">${esc(e.message)}</div>`; return; }
    render();
}

const main = () => S.root.querySelector('#vMain');
function card(title, body, cls = '') { return `<section class="v-card ${cls}"><h3 class="v-card-title">${title}</h3>${body}</section>`; }

function render() {
    const st = S.status;
    const tb = S.root.querySelector('#vToolbar');
    tb.hidden = !S.vk;
    S.root.querySelector('#vAccess').hidden = !st.owner;
    const hasFactor = st.factors.totp || st.factors.passkeys.length > 0;
    if (!hasFactor) return renderFactorSetup(true);
    if (!S.vk && st.freshRead <= 0) return renderConfirm();
    if (!st.setup) return renderPasswordSetup();
    if (!st.hasKey) {
        if (st.owner && !st.initialized) return renderPasswordSetup();   // Passwort gesetzt, Tresor fehlt (abgebrochen) — unten behandelt
        return main().innerHTML = card('🔐 Almost there', `<p>Your vault password is set. The owner of the vault still has to give you access — this happens the next time they open the vault. Come back here afterwards.</p>`);
    }
    if (!S.vk) return renderUnlock();
    if (S.view === 'security') return renderSecurity();
    if (S.view === 'access') return renderAccess();
    if (S.view === 'edit') return renderEdit();
    renderList();
}

// ============================================================ 1) zweite Stufe
function renderFactorSetup(first) {
    const pkOk = !!window.PublicKeyCredential;
    main().innerHTML = card('🛡 Step 1 — Protect the vault with a second step', `
        <p>The vault only opens after a second confirmation besides your login. Set up at least one way:</p>
        <div class="v-choices">
            <div class="v-choice"><b>🔑 Passkey</b><span>Touch ID on this Mac, Face ID on your iPhone, or a security key. Recommended.</span>
                <input class="field-input" id="vPkName" placeholder="Name, e.g. MacBook Touch ID">
                <button class="btn btn-primary" id="vPkAdd" ${pkOk ? '' : 'disabled'}>Add passkey</button></div>
            <div class="v-choice"><b>📱 Code app</b><span>Google Authenticator, Microsoft Authenticator, 1Password … shows a 6-digit code.</span>
                <button class="btn btn-secondary" id="vTotpStart">Set up code app</button>
                <div id="vTotpBox"></div></div>
        </div>`, first ? 'is-setup' : '');
    wireFactorButtons(main());
}
function wireFactorButtons(el) {
    el.querySelector('#vPkAdd')?.addEventListener('click', async () => {
        try {
            const res = await addPasskey(el.querySelector('#vPkName')?.value || '');
            notify.success('Passkey added');
            await afterFactor(res.backupCodes);
        } catch (e) { notify.error(e.message); if (e.data?.needsSecondFactor) refresh(); }
    });
    el.querySelector('#vTotpStart')?.addEventListener('click', async () => {
        try {
            const r = await post('totp_begin');
            const box = el.querySelector('#vTotpBox');
            box.innerHTML = `<ol class="v-steps">
                <li>In your code app choose <i>Add account → Enter a setup key</i> (time based).</li>
                <li>Account: <b>OLQA Vault</b> · Key: <code class="v-secret">${esc(r.secret.match(/.{1,4}/g).join(' '))}</code> <button class="btn btn-small" data-copy="${esc(r.secret)}">Copy</button></li>
                <li>On a phone you can also open this link: <a href="${esc(r.otpauth)}">add to code app</a></li>
                <li>Type the 6-digit code it shows: <input class="field-input v-code" id="vTotpCode" inputmode="numeric" maxlength="6" autocomplete="one-time-code"> <button class="btn btn-primary" id="vTotpOk">Confirm</button></li></ol>`;
            box.querySelector('[data-copy]').addEventListener('click', (e) => copy(e.target.dataset.copy, 'Key'));
            const ok = async () => {
                try { const res = await post('totp_confirm', { code: box.querySelector('#vTotpCode').value }); notify.success('Code app set up'); await afterFactor(res.backupCodes); }
                catch (e) { notify.error(e.message); }
            };
            box.querySelector('#vTotpOk').addEventListener('click', ok);
            box.querySelector('#vTotpCode').addEventListener('keydown', (e) => { if (e.key === 'Enter') ok(); });
            box.querySelector('#vTotpCode').focus();
        } catch (e) { notify.error(e.message); }
    });
}
async function addPasskey(name) {
    const { publicKey: o } = await post('passkey_reg_begin', { name });
    o.challenge = vc.unb64url(o.challenge);
    o.user.id = vc.unb64url(o.user.id);
    o.excludeCredentials = (o.excludeCredentials || []).map((c) => ({ ...c, id: vc.unb64url(c.id) }));
    let cred;
    try { cred = await navigator.credentials.create({ publicKey: o }); }
    catch (e) { throw new Error(e.name === 'NotAllowedError' ? 'Cancelled.' : e.message); }
    return post('passkey_reg_finish', { clientDataJSON: vc.b64url(cred.response.clientDataJSON), attestationObject: vc.b64url(cred.response.attestationObject) });
}
async function afterFactor(codes) {
    if (codes?.length) await showSecretOnce('🧾 Your backup codes', 'Each code works once if you have no access to your passkey or code app. Print them or keep them somewhere safe — they are shown only now.', codes.join('\n'), 'OLQA Vault — backup codes');
    if (S.view === 'security') S.view = 'security';
    await refresh();
}
function showSecretOnce(title, text, secret, printTitle) {
    return new Promise((resolve) => {
        const html = card(title, `<p>${esc(text)}</p><pre class="v-secretbox">${esc(secret)}</pre>
            <div class="v-row"><button class="btn btn-secondary" id="vSCopy">Copy</button><button class="btn btn-secondary" id="vSPrint">🖨 Print</button></div>
            <label class="v-check"><input type="checkbox" id="vSDone"> I have saved this.</label>
            <div class="v-row"><button class="btn btn-primary" id="vSNext" disabled>Continue</button></div>`, 'is-secret');
        main().innerHTML = html;
        S.root.querySelector('#vToolbar').hidden = true;
        const m = main();
        m.querySelector('#vSCopy').addEventListener('click', () => copy(secret, 'Copied'));
        m.querySelector('#vSPrint').addEventListener('click', () => printSecret(printTitle, secret));
        m.querySelector('#vSDone').addEventListener('change', (e) => { m.querySelector('#vSNext').disabled = !e.target.checked; });
        m.querySelector('#vSNext').addEventListener('click', () => resolve());
    });
}
function printSecret(title, secret) {
    const w = window.open('', '_blank', 'width=600,height=700');
    if (!w) return notify.error('Please allow pop-ups to print.');
    w.document.write(`<!doctype html><title>${esc(title)}</title><body style="font:14px system-ui;padding:32px"><h2>${esc(title)}</h2>
        <p>Printed ${esc(new Date().toLocaleString())}. Keep this paper safe.</p><pre style="font:18px ui-monospace,Menlo,monospace;line-height:1.7">${esc(secret)}</pre></body>`);
    w.document.close(); w.focus(); w.print();
}

// ============================================================ 2) Bestätigen
function renderConfirm() {
    const st = S.status;
    const here = st.factors.passkeys.some((p) => p.here);
    main().innerHTML = card('🔐 Confirm it’s you', `
        <p>To open the passwords, confirm with your second step.</p>
        <div class="v-row">${here ? '<button class="btn btn-primary" id="vPkGo">🔑 Use passkey</button>' : ''}</div>
        <div class="v-row"><input class="field-input v-code" id="vCode" placeholder="${st.factors.totp ? '6-digit code or backup code' : 'Backup code'}" autocomplete="one-time-code">
            <button class="btn ${here ? 'btn-secondary' : 'btn-primary'}" id="vCodeGo">Confirm</button></div>`);
    const m = main();
    m.querySelector('#vPkGo')?.addEventListener('click', confirmPasskey);
    const go = async () => {
        try { await post('verify_code', { code: m.querySelector('#vCode').value }); await refresh(); }
        catch (e) { notify.error(e.message); }
    };
    m.querySelector('#vCodeGo').addEventListener('click', go);
    m.querySelector('#vCode').addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
    if (here) m.querySelector('#vPkGo').focus(); else m.querySelector('#vCode').focus();
}
async function confirmPasskey() {
    try {
        const { publicKey: o } = await post('passkey_auth_begin');
        o.challenge = vc.unb64url(o.challenge);
        o.allowCredentials = o.allowCredentials.map((c) => ({ ...c, id: vc.unb64url(c.id) }));
        let a;
        try { a = await navigator.credentials.get({ publicKey: o }); }
        catch (e) { throw new Error(e.name === 'NotAllowedError' ? 'Cancelled.' : e.message); }
        await post('passkey_auth_finish', { id: vc.b64url(a.rawId), clientDataJSON: vc.b64url(a.response.clientDataJSON),
            authenticatorData: vc.b64url(a.response.authenticatorData), signature: vc.b64url(a.response.signature) });
        await refresh();
    } catch (e) { notify.error(e.message); }
}
/** Vor einer Server-Aktion: ist die Bestätigung abgelaufen, erneut fragen (Passkey bevorzugt). */
async function withFresh(fn) {
    try { return await fn(); }
    catch (e) {
        if (!e.data?.needsSecondFactor) throw e;
        const st = S.status;
        if (st.factors.passkeys.some((p) => p.here)) {
            const { publicKey: o } = await post('passkey_auth_begin');
            o.challenge = vc.unb64url(o.challenge);
            o.allowCredentials = o.allowCredentials.map((c) => ({ ...c, id: vc.unb64url(c.id) }));
            const a = await navigator.credentials.get({ publicKey: o });
            await post('passkey_auth_finish', { id: vc.b64url(a.rawId), clientDataJSON: vc.b64url(a.response.clientDataJSON),
                authenticatorData: vc.b64url(a.response.authenticatorData), signature: vc.b64url(a.response.signature) });
        } else {
            const code = window.prompt('Please confirm again: 6-digit code from your code app');
            if (!code) throw new Error('Cancelled.');
            await post('verify_code', { code });
        }
        return fn();
    }
}

// ============================================================ 3) Tresor-Passwort
function pwRules(p) { return p.length >= 12 ? '' : 'At least 12 characters, please.'; }
function renderPasswordSetup() {
    const st = S.status;
    if (st.setup) {   // Owner: Passwort steht, Tresor fehlt noch → mit Passwort entsperren und anlegen
        return renderUnlock(true);
    }
    main().innerHTML = card('🔑 Step 2 — Choose your vault password', `
        <p>This password encrypts your key <b>here in the browser</b>. It never leaves this computer — nobody can reset it for you. Use something long that you do not use anywhere else.</p>
        <div class="v-form"><label>Vault password<input type="password" class="field-input" id="vP1" autocomplete="new-password"></label>
        <label>Repeat<input type="password" class="field-input" id="vP2" autocomplete="new-password"></label></div>
        <div class="v-row"><button class="btn btn-primary" id="vPGo">Create my key</button></div>`);
    const m = main();
    m.querySelector('#vP1').focus();
    m.querySelector('#vPGo').addEventListener('click', async () => {
        const p1 = m.querySelector('#vP1').value, p2 = m.querySelector('#vP2').value;
        const bad = pwRules(p1) || (p1 !== p2 ? 'The two passwords differ.' : '');
        if (bad) return notify.error(bad);
        const btn = m.querySelector('#vPGo'); btn.disabled = true; btn.textContent = 'Creating…';
        try {
            const mem = await vc.createMember(p1);
            await showSecretOnce('🧯 Your recovery key', 'If you ever forget your vault password, this key opens your vault. Without the password AND this key the vault cannot be opened — not even by an administrator. Print it and keep it safe.',
                mem.recoveryCode, 'OLQA Vault — recovery key');
            await withFresh(() => post('setup', { publicKey: mem.publicKey, privWrapPw: mem.privWrapPw, privWrapRec: mem.privWrapRec }));
            S.status = await get('status');
            if (S.status.owner && !S.status.initialized) {
                const raw = vc.newVaultKey();
                const wrapped = await vc.wrapVaultKeyFor(raw, mem.publicKey);
                await withFresh(() => post('init', { wrappedVaultKey: wrapped }));
                S.priv = mem.privateKey; S.vkRaw = raw; S.vk = (await vc.openVaultKey(wrapped, mem.privateKey)).key;
                notify.success('Vault created');
                await loadItems();
            }
            await refresh();
        } catch (e) { notify.error(e.message); btn.disabled = false; btn.textContent = 'Create my key'; }
    });
}

// ============================================================ 4) Entsperren
function renderUnlock(ownerInit = false) {
    main().innerHTML = card('🔓 Unlock the vault', `
        <div class="v-form"><label>Vault password<input type="password" class="field-input" id="vPw" autocomplete="current-password"></label></div>
        <div class="v-row"><button class="btn btn-primary" id="vUnlock">Unlock</button>
        <button class="btn btn-link" id="vForgot">Forgot the vault password?</button></div>
        <div id="vRecBox"></div>`);
    const m = main();
    m.querySelector('#vPw').focus();
    const go = async () => {
        const btn = m.querySelector('#vUnlock'); btn.disabled = true; btn.textContent = 'Unlocking…';
        try {
            const k = await withFresh(() => get('keys'));
            const priv = await vc.openPrivWithPassword(k.privWrapPw, m.querySelector('#vPw').value);
            if (!k.wrappedVaultKey) {
                if (!(S.status.owner && ownerInit)) throw new Error('You do not have the vault key yet.');
                const raw = vc.newVaultKey();
                const wrapped = await vc.wrapVaultKeyFor(raw, k.publicKey);
                await withFresh(() => post('init', { wrappedVaultKey: wrapped }));
                k.wrappedVaultKey = wrapped;
            }
            const v = await vc.openVaultKey(k.wrappedVaultKey, priv);
            S.priv = priv; S.vkRaw = v.raw; S.vk = v.key;
            await loadItems(); touch();
            S.status = await get('status');
            if (S.status.owner && S.status.pendingMembers > 0) await giveKeysToWaiting(true);
            render();
        } catch (e) { notify.error(e.message); btn.disabled = false; btn.textContent = 'Unlock'; }
    };
    m.querySelector('#vUnlock').addEventListener('click', go);
    m.querySelector('#vPw').addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
    m.querySelector('#vForgot').addEventListener('click', () => {
        m.querySelector('#vRecBox').innerHTML = `<div class="v-form"><label>Recovery key<input class="field-input v-mono" id="vRec" placeholder="XXXX-XXXX-…" autocomplete="off"></label>
            <label>New vault password<input type="password" class="field-input" id="vN1" autocomplete="new-password"></label>
            <label>Repeat<input type="password" class="field-input" id="vN2" autocomplete="new-password"></label></div>
            <div class="v-row"><button class="btn btn-primary" id="vRecGo">Set new password</button></div>`;
        m.querySelector('#vRecGo').addEventListener('click', async () => {
            const n1 = m.querySelector('#vN1').value, n2 = m.querySelector('#vN2').value;
            const bad = pwRules(n1) || (n1 !== n2 ? 'The two passwords differ.' : '');
            if (bad) return notify.error(bad);
            try {
                const r = await withFresh(() => get('recovery'));
                const out = await vc.recoverWithCode(r.privWrapRec, m.querySelector('#vRec').value, n1);
                await withFresh(() => post('change_password', { privWrapPw: out.privWrapPw }));
                notify.success('New vault password set. Unlock with it now.');
                renderUnlock(ownerInit);
            } catch (e) { notify.error(e.message); }
        });
    });
}

async function loadItems() {
    const r = await withFresh(() => get('items'));
    const out = [];
    for (const it of r.items) {
        try { out.push({ id: Number(it.id), ...(await vc.decryptItem(S.vk, it.Iv, it.Ciphertext)), modifiedAt: it.modified_at, modifiedBy: it.modifiedBy }); }
        catch { out.push({ id: Number(it.id), title: '⚠ Cannot be decrypted', broken: true }); }
    }
    S.items = out.sort((a, b) => String(a.title).localeCompare(String(b.title), undefined, { sensitivity: 'base' }));
}

// ============================================================ Liste
function renderList() {
    if (!S.vk || S.view !== 'list') return;
    const q = S.q;
    const list = S.items.filter((i) => !q || [i.title, i.username, i.url, i.notes].some((v) => String(v || '').toLowerCase().includes(q)));
    const pending = S.status.owner && S.status.pendingMembers > 0
        ? `<div class="v-banner">👥 ${S.status.pendingMembers} person(s) set a vault password and wait for access. <button class="btn btn-small btn-primary" id="vGive">Give access</button></div>` : '';
    main().innerHTML = pending + (list.length ? `<div class="v-list">${list.map((i) => `
        <div class="v-item" data-id="${i.id}">
            <div class="v-item-main"><div class="v-title">${esc(i.title || '(no title)')}</div>
                <div class="v-sub">${i.url ? `<a href="${esc(safeUrl(i.url))}" target="_blank" rel="noopener noreferrer">${esc(i.url.replace(/^https?:\/\//, '').slice(0, 60))}</a>` : ''}${i.username ? `<span>👤 ${esc(i.username)}</span>` : ''}</div>
                ${S.reveal.has(i.id) ? `<div class="v-pass v-mono">${esc(i.password || '')}</div>` : ''}
                ${i.notes && S.reveal.has(i.id) ? `<div class="v-notes">${esc(i.notes)}</div>` : ''}</div>
            <div class="v-actions">
                ${i.username ? `<button class="btn btn-small" data-cu="${i.id}" title="Copy user name">👤 Copy user</button>` : ''}
                ${i.password ? `<button class="btn btn-small btn-primary" data-cp="${i.id}" title="Copy password">🔑 Copy password</button>` : ''}
                <button class="btn btn-small" data-rv="${i.id}">${S.reveal.has(i.id) ? 'Hide' : 'Show'}</button>
                ${i.broken ? '' : `<button class="btn btn-small" data-ed="${i.id}">Edit</button>`}
            </div></div>`).join('')}</div>`
        : `<div class="v-empty">${S.items.length ? 'Nothing matches the search.' : 'No passwords yet — add the first one with “+ New password”.'}</div>`);
    const m = main();
    m.querySelector('#vGive')?.addEventListener('click', () => giveKeysToWaiting(false));
    m.querySelectorAll('[data-cu]').forEach((b) => b.addEventListener('click', () => copy(byId(b.dataset.cu).username, 'User name copied')));
    m.querySelectorAll('[data-cp]').forEach((b) => b.addEventListener('click', () => copy(byId(b.dataset.cp).password, 'Password copied — clipboard clears in 60 s', true)));
    m.querySelectorAll('[data-rv]').forEach((b) => b.addEventListener('click', () => { const id = Number(b.dataset.rv); S.reveal.has(id) ? S.reveal.delete(id) : S.reveal.add(id); renderList(); }));
    m.querySelectorAll('[data-ed]').forEach((b) => b.addEventListener('click', () => { S.editing = { ...byId(b.dataset.ed) }; S.view = 'edit'; render(); }));
}
const byId = (id) => S.items.find((i) => i.id === Number(id)) || {};
function safeUrl(u) { const s = String(u).trim(); return /^https?:\/\//i.test(s) ? s : 'https://' + s.replace(/^[a-z]+:/i, ''); }
async function copy(text, msg, clear = false) {
    try {
        await navigator.clipboard.writeText(String(text || ''));
        notify.success(msg);
        if (clear) setTimeout(async () => { try { if ((await navigator.clipboard.readText()) === text) await navigator.clipboard.writeText(''); } catch { /* kein Lesezugriff */ } }, 60000);
    } catch { notify.error('Copy failed'); }
}

// ============================================================ Bearbeiten
function renderEdit() {
    const e = S.editing;
    main().innerHTML = card(e.id ? 'Edit password' : 'New password', `
        <div class="v-form v-form-wide">
            <label>Title<input class="field-input" id="eT" value="${esc(e.title)}" placeholder="e.g. Parish Wi-Fi, OneLicense, Organ builder portal"></label>
            <label>Website<input class="field-input" id="eU" value="${esc(e.url)}" placeholder="https://…"></label>
            <label>User name / email<input class="field-input" id="eN" value="${esc(e.username)}" autocomplete="off"></label>
            <label>Password<span class="v-row"><input class="field-input v-mono" id="eP" type="password" value="${esc(e.password)}" autocomplete="new-password">
                <button class="btn btn-small" id="eShow" type="button">Show</button><button class="btn btn-small" id="eGen" type="button">🎲 Generate</button></span></label>
            <label>Notes<textarea class="field-input" id="eX" rows="4">${esc(e.notes)}</textarea></label>
        </div>
        ${e.modifiedAt ? `<p class="v-meta">Last changed ${esc(e.modifiedAt)}${e.modifiedBy ? ' by ' + esc(e.modifiedBy) : ''}</p>` : ''}
        <div class="v-row"><button class="btn btn-primary" id="eSave">Save</button><button class="btn btn-secondary" id="eCancel">Cancel</button>
            ${e.id ? '<button class="btn btn-danger" id="eDel">Delete</button>' : ''}</div>`);
    const m = main();
    m.querySelector('#eT').focus();
    m.querySelector('#eShow').addEventListener('click', (ev) => { const p = m.querySelector('#eP'); p.type = p.type === 'password' ? 'text' : 'password'; ev.target.textContent = p.type === 'password' ? 'Show' : 'Hide'; });
    m.querySelector('#eGen').addEventListener('click', () => { const p = m.querySelector('#eP'); p.value = vc.generatePassword(20); p.type = 'text'; m.querySelector('#eShow').textContent = 'Hide'; });
    m.querySelector('#eCancel').addEventListener('click', () => { S.editing = null; S.view = 'list'; render(); });
    m.querySelector('#eSave').addEventListener('click', async () => {
        const item = { title: m.querySelector('#eT').value.trim(), url: m.querySelector('#eU').value.trim(), username: m.querySelector('#eN').value.trim(),
                       password: m.querySelector('#eP').value, notes: m.querySelector('#eX').value };
        if (!item.title) return notify.error('Please enter a title.');
        try {
            const box = await vc.encryptItem(S.vk, item);
            await withFresh(() => post('save', { id: e.id || 0, iv: box.iv, ct: box.ct }));
            notify.success('Saved');
            await loadItems(); S.editing = null; S.view = 'list'; render();
        } catch (err) { notify.error(err.message); }
    });
    m.querySelector('#eDel')?.addEventListener('click', async () => {
        if (!(await confirm({ title: 'Delete password', message: `Delete “${e.title}”? This cannot be undone.`, danger: true, confirmText: 'Delete' }))) return;
        try { await withFresh(() => post('delete', { id: e.id })); notify.success('Deleted'); await loadItems(); S.editing = null; S.view = 'list'; render(); }
        catch (err) { notify.error(err.message); }
    });
}

// ============================================================ Sicherheit
function renderSecurity() {
    const f = S.status.factors;
    main().innerHTML = card('🛡 Security', `
        <h4>Passkeys</h4>
        <ul class="v-plain">${f.passkeys.map((p) => `<li>🔑 ${esc(p.name)} <span class="v-meta">added ${esc(String(p.created).slice(0, 10))}${p.lastUsed ? ', last used ' + esc(String(p.lastUsed).slice(0, 10)) : ''}${p.here ? '' : ' · other website'}</span>
            <button class="btn btn-small" data-pkdel="${p.id}">Remove</button></li>`).join('') || '<li class="v-meta">none</li>'}</ul>
        <div class="v-row"><input class="field-input" id="vPkName" placeholder="Name, e.g. iPhone"><button class="btn btn-secondary" id="vPkAdd">Add passkey</button></div>
        <h4>Code app</h4>
        ${f.totp ? '<p>📱 Set up. <button class="btn btn-small" id="vTotpDel">Remove</button></p>' : '<div class="v-row"><button class="btn btn-secondary" id="vTotpStart">Set up code app</button></div><div id="vTotpBox"></div>'}
        <h4>Backup codes</h4>
        <p>${f.backupLeft} of 10 left. <button class="btn btn-small" id="vBackupNew">Make new codes</button></p>
        <h4>Vault password</h4>
        <div class="v-form"><label>Current<input type="password" class="field-input" id="vC0" autocomplete="current-password"></label>
            <label>New<input type="password" class="field-input" id="vC1" autocomplete="new-password"></label>
            <label>Repeat<input type="password" class="field-input" id="vC2" autocomplete="new-password"></label></div>
        <div class="v-row"><button class="btn btn-secondary" id="vChg">Change vault password</button><button class="btn btn-link" id="vBack">← Back to passwords</button></div>`);
    const m = main();
    wireFactorButtons(m);
    m.querySelector('#vBack').addEventListener('click', () => { S.view = 'list'; render(); });
    m.querySelectorAll('[data-pkdel]').forEach((b) => b.addEventListener('click', async () => {
        try { await withFresh(() => post('passkey_remove', { id: Number(b.dataset.pkdel) })); notify.success('Passkey removed'); await refresh(); } catch (e) { notify.error(e.message); }
    }));
    m.querySelector('#vTotpDel')?.addEventListener('click', async () => {
        try { await withFresh(() => post('totp_remove')); notify.success('Code app removed'); await refresh(); } catch (e) { notify.error(e.message); }
    });
    m.querySelector('#vBackupNew').addEventListener('click', async () => {
        if (!(await confirm({ title: 'New backup codes', message: 'The old codes stop working. Continue?', confirmText: 'Make new codes' }))) return;
        try { const r = await withFresh(() => post('backup_new')); await afterFactor(r.backupCodes); } catch (e) { notify.error(e.message); }
    });
    m.querySelector('#vChg').addEventListener('click', async () => {
        const n1 = m.querySelector('#vC1').value, n2 = m.querySelector('#vC2').value;
        const bad = pwRules(n1) || (n1 !== n2 ? 'The two new passwords differ.' : '');
        if (bad) return notify.error(bad);
        try {
            const k = await withFresh(() => get('keys'));
            const w = await vc.rewrapPassword(k.privWrapPw, m.querySelector('#vC0').value, n1);
            await withFresh(() => post('change_password', { privWrapPw: w }));
            notify.success('Vault password changed');
            ['#vC0', '#vC1', '#vC2'].forEach((s) => { m.querySelector(s).value = ''; });
        } catch (e) { notify.error(e.message); }
    });
}

// ============================================================ Zugang (Owner)
async function renderAccess() {
    main().innerHTML = card('👥 Access', '<p class="v-meta">Loading…</p>');
    let r;
    try { r = await withFresh(() => get('members')); } catch (e) { return notify.error(e.message); }
    const members = r.members.filter((x) => x.member);
    const others = r.members.filter((x) => !x.member);
    const fps = {};
    for (const x of members) if (x.publicKey) fps[x.id] = await vc.fingerprint(x.publicKey);
    const stateOf = (x) => x.hasKey ? '<span class="v-chip is-green">has access</span>'
        : x.setup ? `<span class="v-chip is-amber">waiting for you</span> <button class="btn btn-small btn-primary" data-wrap="${x.id}">Give access</button>`
        : '<span class="v-chip">invited — has not opened the vault yet</span>';
    main().innerHTML = card('👥 Access', `
        <p>Everyone with access sees all passwords. A person you add opens “Passwords”, sets up their second step and their own vault password; then you give them the key here (or it happens when you next unlock).</p>
        <table class="v-table"><thead><tr><th>Person</th><th>Status</th><th>Key fingerprint</th><th></th></tr></thead><tbody>
        ${members.map((x) => `<tr><td>${esc(x.name || x.email)}${x.self ? ' <span class="v-meta">(you, owner)</span>' : ''}</td><td>${x.self ? '<span class="v-chip is-green">owner</span>' : stateOf(x)}</td>
            <td class="v-mono v-meta">${esc(fps[x.id] || '')}</td>
            <td>${x.self ? '' : `<button class="btn btn-small" data-reset="${x.id}" title="Forgot password and recovery key: they set up again">Reset</button> <button class="btn btn-small btn-danger" data-revoke="${x.id}">Remove</button>`}</td></tr>`).join('')}
        </tbody></table>
        <div class="v-row"><select class="field-select" id="vGrantSel"><option value="">Add a person…</option>${others.map((x) => `<option value="${x.id}">${esc(x.name || x.email)}</option>`).join('')}</select>
            <button class="btn btn-primary" id="vGrant">Add</button><button class="btn btn-link" id="vBack">← Back to passwords</button></div>
        <p class="v-meta">Removing a person stops the server from giving them the encrypted data. Passwords they already saw are not changed — change important ones afterwards.</p>`);
    const m = main();
    m.querySelector('#vBack').addEventListener('click', () => { S.view = 'list'; render(); });
    m.querySelector('#vGrant').addEventListener('click', async () => {
        const id = Number(m.querySelector('#vGrantSel').value); if (!id) return;
        try { await withFresh(() => post('grant', { userId: id })); notify.success('Added — they can now set up their vault password'); renderAccess(); } catch (e) { notify.error(e.message); }
    });
    m.querySelectorAll('[data-wrap]').forEach((b) => b.addEventListener('click', async () => {
        const x = members.find((y) => y.id === Number(b.dataset.wrap));
        try { await wrapFor(x); notify.success(`${x.name || 'They'} now has access`); S.status = await get('status'); renderAccess(); } catch (e) { notify.error(e.message); }
    }));
    m.querySelectorAll('[data-revoke]').forEach((b) => b.addEventListener('click', async () => {
        const x = members.find((y) => y.id === Number(b.dataset.revoke));
        if (!(await confirm({ title: 'Remove access', message: `Remove ${x.name || x.email} from the vault?`, danger: true, confirmText: 'Remove' }))) return;
        try { await withFresh(() => post('revoke', { userId: x.id })); notify.success('Removed'); renderAccess(); } catch (e) { notify.error(e.message); }
    }));
    m.querySelectorAll('[data-reset]').forEach((b) => b.addEventListener('click', async () => {
        const x = members.find((y) => y.id === Number(b.dataset.reset));
        if (!(await confirm({ title: 'Reset vault key', message: `${x.name || x.email} sets a new vault password and gets the key from you again. Continue?`, confirmText: 'Reset' }))) return;
        try { await withFresh(() => post('reset', { userId: x.id })); notify.success('Reset'); renderAccess(); } catch (e) { notify.error(e.message); }
    }));
}
async function wrapFor(x) {
    const wrapped = await vc.wrapVaultKeyFor(S.vkRaw, x.publicKey);
    await withFresh(() => post('wrap', { userId: x.id, wrappedVaultKey: wrapped }));
}
async function giveKeysToWaiting(silent) {
    try {
        const r = await withFresh(() => get('members'));
        const waiting = r.members.filter((x) => x.member && x.setup && !x.hasKey && !x.self);
        if (!waiting.length) return;
        const names = waiting.map((x) => x.name || x.email).join(', ');
        if (!(await confirm({ title: 'Give access', message: `${names} set up a vault password and wait for access. Give them the key now?`, confirmText: 'Give access' }))) return;
        for (const x of waiting) await wrapFor(x);
        notify.success(`Access given: ${names}`);
        S.status = await get('status');
        if (!silent) render();
    } catch (e) { notify.error(e.message); }
}
