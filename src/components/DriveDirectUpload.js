/**
 * src/components/DriveDirectUpload.js — Datei direkt aus dem Browser zu Google Drive hochladen.
 *
 * Der Server (api/drive-upload.php) erzeugt nur die Resumable-Session im Staging-Ordner
 * Archiv/_incoming; der Inhalt geht in Chunks DIREKT an googleapis.com — kein 8-MB-Limit,
 * keine Last auf unserem Server. Google liefert für diese Session CORS-Header für unsere
 * Origin (bei der Session-Erzeugung übergeben; getestet 13.09.2026).
 *
 * Wichtig: Die Chunk-PUTs laufen per XMLHttpRequest ohne Cookies/CSRF-Header
 * (der fetch-interceptor greift nur bei same-origin /api/-Aufrufen und nie bei XHR).
 *
 * Exports:
 *   computeSha1(file, { onProgress, signal })                  → '40-hex'
 *   uploadToDrive(file, { onProgress, signal, sha1, chunkSize }) → { fileId, name, stagingName, size, md5, sha1, mime }
 *   attachStagedFile(fileId, workId, fileTypeId, title?)       → { ok, file:{Files-Row}, fileName, alreadyAttached? }
 *   discardStagedFile(fileId)                                  → { ok, fileId }
 *   fetchStagedTemp(fileId, { signal, pollMs })                → { tempFile, sha1, size, pageCount, fileId }
 *   Sha1Hasher                                                 — inkrementelles SHA-1 (auch für Tests)
 *
 * onProgress({ phase: 'hash'|'upload'|'finish', loaded, total, percent })
 */

const DRIVE_UPLOAD_ENDPOINT = '/api/drive-upload.php';

const MIB = 1024 * 1024;
const QUANTUM = 256 * 1024;                 // Google verlangt Vielfache von 256 KiB (außer letztem Chunk)
const DEFAULT_CHUNK = 8 * MIB;
const NATIVE_HASH_LIMIT = 64 * MIB;         // bis hier crypto.subtle (ganze Datei im Speicher), darüber inkrementell
const HASH_SLICE = 8 * MIB;
const MAX_RETRIES = 6;

// ─────────────── Server-Aufrufe ───────────────

async function callApi(action, payload = {}, signal) {
    const res = await fetch(DRIVE_UPLOAD_ENDPOINT, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, ...payload }),
        signal,
    });
    const data = await res.json().catch(() => null);
    if (!res.ok || !data || data.error) {
        const err = new Error(data?.error || `Upload server error (${res.status})`);
        err.status = res.status;
        err.code = data?.code || '';
        throw err;
    }
    return data;
}

function abortError() {
    return new DOMException('Upload aborted', 'AbortError');
}

function sleep(ms, signal) {
    return new Promise((resolve, reject) => {
        if (signal?.aborted) return reject(abortError());
        const t = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolve(); }, ms);
        function onAbort() { clearTimeout(t); reject(abortError()); }
        signal?.addEventListener('abort', onAbort, { once: true });
    });
}

function report(onProgress, phase, loaded, total) {
    if (typeof onProgress !== 'function') return;
    try {
        onProgress({ phase, loaded, total, percent: total > 0 ? Math.min(100, Math.round(loaded / total * 100)) : 100 });
    } catch { /* Fortschrittsanzeige darf den Upload nie abbrechen */ }
}

// ─────────────── SHA-1 ───────────────

/** Inkrementelles SHA-1 (crypto.subtle kann nicht streamen). */
class Sha1Hasher {
    constructor() {
        this.h = new Int32Array([0x67452301, 0xEFCDAB89 | 0, 0x98BADCFE | 0, 0x10325476, 0xC3D2E1F0 | 0]);
        this.buf = new Uint8Array(64);
        this.bufLen = 0;
        this.total = 0;
        this.w = new Int32Array(80);
    }

    update(bytes) {
        const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
        let off = 0;
        const n = data.length;
        this.total += n;
        if (this.bufLen > 0) {
            const take = Math.min(64 - this.bufLen, n);
            this.buf.set(data.subarray(0, take), this.bufLen);
            this.bufLen += take;
            off = take;
            if (this.bufLen === 64) { this._block(this.buf, 0); this.bufLen = 0; }
        }
        while (off + 64 <= n) { this._block(data, off); off += 64; }
        if (off < n) { this.buf.set(data.subarray(off), 0); this.bufLen = n - off; }
        return this;
    }

    _block(d, o) {
        const w = this.w;
        for (let i = 0; i < 16; i++, o += 4) w[i] = (d[o] << 24) | (d[o + 1] << 16) | (d[o + 2] << 8) | d[o + 3];
        for (let i = 16; i < 80; i++) { const t = w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16]; w[i] = (t << 1) | (t >>> 31); }
        const h = this.h;
        let a = h[0], b = h[1], c = h[2], dd = h[3], e = h[4];
        for (let i = 0; i < 80; i++) {
            let f, k;
            if (i < 20)      { f = (b & c) | (~b & dd);          k = 0x5A827999; }
            else if (i < 40) { f = b ^ c ^ dd;                   k = 0x6ED9EBA1; }
            else if (i < 60) { f = (b & c) | (b & dd) | (c & dd); k = 0x8F1BBCDC | 0; }
            else             { f = b ^ c ^ dd;                   k = 0xCA62C1D6 | 0; }
            const t = (((a << 5) | (a >>> 27)) + f + e + k + w[i]) | 0;
            e = dd; dd = c; c = (b << 30) | (b >>> 2); b = a; a = t;
        }
        h[0] = (h[0] + a) | 0; h[1] = (h[1] + b) | 0; h[2] = (h[2] + c) | 0; h[3] = (h[3] + dd) | 0; h[4] = (h[4] + e) | 0;
    }

    /** Hex-Digest; der Hasher ist danach verbraucht. */
    hex() {
        const bits = this.total * 8;
        const pad = new Uint8Array(((this.bufLen < 56 ? 56 : 120) - this.bufLen) + 8);
        pad[0] = 0x80;
        const hi = Math.floor(bits / 0x100000000), lo = bits >>> 0;
        const L = pad.length;
        pad[L - 8] = hi >>> 24; pad[L - 7] = hi >>> 16; pad[L - 6] = hi >>> 8; pad[L - 5] = hi;
        pad[L - 4] = lo >>> 24; pad[L - 3] = lo >>> 16; pad[L - 2] = lo >>> 8; pad[L - 1] = lo;
        const total = this.total;
        this.update(pad);
        this.total = total;
        return Array.from(this.h, v => (v >>> 0).toString(16).padStart(8, '0')).join('');
    }
}

function toHex(buffer) {
    return Array.from(new Uint8Array(buffer), b => b.toString(16).padStart(2, '0')).join('');
}

/** SHA-1 einer Datei/Blob. Kleine Dateien nativ, große in 8-MiB-Scheiben (UI bleibt bedienbar). */
export async function computeSha1(file, { onProgress, signal } = {}) {
    const total = file.size;
    report(onProgress, 'hash', 0, total);
    if (total <= NATIVE_HASH_LIMIT && globalThis.crypto?.subtle) {
        const buf = await file.arrayBuffer();
        if (signal?.aborted) throw abortError();
        const hex = toHex(await crypto.subtle.digest('SHA-1', buf));
        report(onProgress, 'hash', total, total);
        return hex;
    }
    const hasher = new Sha1Hasher();
    for (let off = 0; off < total; off += HASH_SLICE) {
        if (signal?.aborted) throw abortError();
        const chunk = await file.slice(off, Math.min(off + HASH_SLICE, total)).arrayBuffer();
        hasher.update(new Uint8Array(chunk));
        report(onProgress, 'hash', Math.min(off + HASH_SLICE, total), total);
    }
    return hasher.hex();
}

// ─────────────── Chunk-Upload ───────────────

/**
 * Ein PUT an die Session-URL. body = Blob (Chunk) oder null (Status-Abfrage „bytes *\/size").
 * → { status, range, body }  (status 0 = Netzwerkfehler)
 */
function putToSession(url, body, contentRange, signal, onUploadProgress) {
    return new Promise((resolve, reject) => {
        if (signal?.aborted) return reject(abortError());
        const xhr = new XMLHttpRequest();
        xhr.open('PUT', url, true);
        xhr.withCredentials = false;                         // keine Cookies an Google
        xhr.setRequestHeader('Content-Range', contentRange); // einziger Header — kein CSRF/Authorization
        const onAbort = () => xhr.abort();
        signal?.addEventListener('abort', onAbort, { once: true });
        if (body && onUploadProgress) xhr.upload.onprogress = e => onUploadProgress(e.loaded);
        const done = () => signal?.removeEventListener('abort', onAbort);
        xhr.onload = () => {
            done();
            let json = null;
            try { json = xhr.responseText ? JSON.parse(xhr.responseText) : null; } catch { /* 308 ohne Body */ }
            resolve({ status: xhr.status, range: xhr.getResponseHeader('Range') || '', body: json });
        };
        xhr.onerror = () => { done(); resolve({ status: 0, range: '', body: null }); };
        xhr.ontimeout = xhr.onerror;
        xhr.onabort = () => { done(); reject(abortError()); };
        xhr.send(body ?? null);
    });
}

/** "bytes=0-1048575" → nächster Offset (1048576); ohne Range-Header → 0. */
function nextOffsetFromRange(range) {
    const m = /bytes=0-(\d+)/.exec(range || '');
    return m ? Number(m[1]) + 1 : 0;
}

/**
 * Lädt eine Datei direkt zu Drive (Staging) hoch.
 * @param {File|Blob} file   (Blob braucht .name)
 * @param {object} [opts]  onProgress, signal (AbortController.signal), sha1 (schon berechnet), chunkSize
 * @returns {Promise<{fileId, name, stagingName, size, md5, sha1, mime}>}
 */
export async function uploadToDrive(file, { onProgress, signal, sha1, chunkSize } = {}) {
    if (!file || typeof file.size !== 'number') throw new Error('No file');
    const size = file.size;
    const hash = sha1 || await computeSha1(file, { onProgress, signal });

    const session = await callApi('start', { name: file.name || 'upload', size, mime: file.type || '', sha1: hash }, signal);
    const url = session.uploadUrl;
    let chunk = Number(chunkSize || session.chunkSize || DEFAULT_CHUNK);
    chunk = Math.max(QUANTUM, Math.floor(chunk / QUANTUM) * QUANTUM);

    let offset = 0;
    let result = null;
    let failures = 0;
    report(onProgress, 'upload', 0, size);

    while (!result) {
        const end = Math.min(offset + chunk, size);
        const r = await putToSession(url, file.slice(offset, end), `bytes ${offset}-${end - 1}/${size}`, signal,
            loaded => report(onProgress, 'upload', offset + loaded, size));

        if (r.status === 200 || r.status === 201) { result = r.body || {}; break; }
        if (r.status === 308) { offset = nextOffsetFromRange(r.range); failures = 0; report(onProgress, 'upload', offset, size); continue; }
        if (r.status === 404 || r.status === 410) {
            const err = new Error('Upload session expired — please upload the file again.');
            err.code = 'SESSION_EXPIRED';
            throw err;
        }
        const retryable = r.status === 0 || r.status === 408 || r.status === 429 || r.status >= 500;
        if (!retryable || ++failures > MAX_RETRIES) {
            const err = new Error(`Upload to Google Drive failed (${r.status || 'network error'})`);
            err.status = r.status;
            throw err;
        }
        // Exponentielles Backoff mit Jitter, dann bei Google nachfragen, wie viel angekommen ist.
        await sleep(Math.min(32000, 1000 * 2 ** (failures - 1)) + Math.random() * 500, signal);
        const q = await putToSession(url, null, `bytes */${size}`, signal);
        if (q.status === 200 || q.status === 201) { result = q.body || {}; break; }
        if (q.status === 308) offset = nextOffsetFromRange(q.range);
        else if (q.status === 404 || q.status === 410) {
            const err = new Error('Upload session expired — please upload the file again.');
            err.code = 'SESSION_EXPIRED';
            throw err;
        }
        // sonst (Netz weiterhin weg): gleicher Offset, nächster Versuch
    }

    report(onProgress, 'finish', size, size);
    const fin = await callApi('finish', result.id
        ? { fileId: result.id, size, sha1: hash }
        : { stagingName: session.stagingName, size, sha1: hash }, signal);
    return {
        fileId: fin.fileId,
        name: fin.name,
        stagingName: fin.stagingName,
        size: fin.size,
        md5: fin.md5,
        sha1: fin.sha1 || hash,
        mime: fin.mime,
    };
}

// ─────────────── Staging-Datei weiterverarbeiten ───────────────

/** Staging-Datei ins Werk verschieben + Files-Row anlegen. Danach Files-Cache neu laden (dataService.load('Files', true)). */
export function attachStagedFile(fileId, workId, fileTypeId = null, title = '') {
    return callApi('attach', { fileId, workId, fileTypeId, title });
}

/** Staging-Datei verwerfen (Drive-Papierkorb). */
export function discardStagedFile(fileId) {
    return callApi('discard', { fileId });
}

/**
 * Staging-PDF als tempFile für archive-import.php bereitstellen (Analyse/Vorschau).
 * Große Dateien laufen serverseitig als Job — hier wird bis zum Ergebnis gepollt.
 */
export async function fetchStagedTemp(fileId, { signal, pollMs = 2000 } = {}) {
    const first = await callApi('fetch_temp', { fileId }, signal);
    if (!first.job) return first;
    for (;;) {
        await sleep(pollMs, signal);
        const st = await callApi('fetch_temp_status', { job: first.job }, signal);
        if (st.status === 'done') return st.result;
        if (st.status === 'error') throw new Error(st.error || 'Download failed');
    }
}

export default { uploadToDrive, computeSha1, attachStagedFile, discardStagedFile, fetchStagedTemp, Sha1Hasher };
