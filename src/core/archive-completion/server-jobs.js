/**
 * /src/core/archive-completion/server-jobs.js
 * Aufrufe an api/archive-import.php — direkt oder als Hintergrund-Job mit Status-Abfrage.
 *
 * Warum Jobs: nginx kappt jeden Request nach 60 s. Lange Aufgaben (KI-Inhaltsverzeichnis,
 * Seiten loeschen/drehen auf Drive) startet der Server mit { async: true }, antwortet sofort
 * mit einer Job-ID und rechnet weiter; hier wird per { action:'toc_status', job } gepollt.
 */

const ARCHIVE_IMPORT_API = '/api/archive-import.php';

/**
 * POST an archive-import.php. Liefert immer ein Objekt — bei kaputter Antwort
 * { error: 'Invalid server response' }, bei HTTP-Fehler ohne error-Feld { error: 'HTTP n' }.
 * Netzwerkfehler/Abbruch werfen (wie fetch).
 */
export async function postArchive(body, { signal, endpoint = ARCHIVE_IMPORT_API, fetchImpl = globalThis.fetch } = {}) {
    const res = await fetchImpl(endpoint, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin', body: JSON.stringify(body), signal,
    });
    const txt = await res.text();
    let data; try { data = JSON.parse(txt); } catch { data = { error: 'Invalid server response' }; }
    if (!data || typeof data !== 'object') data = { error: 'Invalid server response' };
    if (!res.ok && !data.error) data.error = 'HTTP ' + res.status;
    return data;
}

const sleep = (ms, signal) => new Promise((resolve) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => { clearTimeout(t); resolve(); }, { once: true });
});

/**
 * Server-Aufgabe als Hintergrund-Job. Rueckgabe: das Ergebnis des Jobs — oder
 * { error } (feststehender Fehlschlag), oder { error, unknown: true } wenn der Ausgang NICHT
 * feststeht (Kontakt verloren, Zeitueberschreitung, Abbruch), damit der Aufrufer nichts behauptet.
 * Abbruch per signal: { error: 'Aborted', aborted: true, unknown: true, job } — der Server
 * rechnet weiter, nur das Warten endet.
 *
 * @param {object} body  z. B. { action:'analyze_toc', drive_id }
 * @param {object|Function} [opts]  { onProgress({done,total}), signal, pollMs=2500, timeoutMs=30min,
 *                                    endpoint, fetchImpl } — oder direkt onProgress (alte Signatur)
 */
export async function runServerJob(body, opts = {}) {
    if (typeof opts === 'function') opts = { onProgress: opts };
    const { onProgress, signal, pollMs = 2500, timeoutMs = 30 * 60 * 1000 } = opts;
    const call = (b) => postArchive(b, opts);
    const aborted = (job) => ({ error: 'Aborted', aborted: true, unknown: !!job, job });

    if (signal?.aborted) return aborted(null);
    let start;
    try { start = await call({ ...body, async: true }); }
    catch (err) {
        if (signal?.aborted) return { ...aborted(null), unknown: true };
        return { error: err?.message || 'Network error', unknown: true };
    }
    if (start.error || !start.job) return start;       // Fehler — oder Server ohne Job-Modus: Ergebnis direkt
    const t0 = Date.now();
    let misses = 0;
    while (Date.now() - t0 < timeoutMs) {
        await sleep(pollMs, signal);
        if (signal?.aborted) return aborted(start.job);
        let st;
        try { st = await call({ action: 'toc_status', job: start.job }); }
        catch (err) {
            if (signal?.aborted) return aborted(start.job);
            st = { error: err?.message || 'Network error' };
        }
        if (st.status === 'done') return st.result || { error: 'No result' };
        if (st.status === 'error') return { error: st.error || 'The server task failed', code: st.result?.code };
        if (st.status === 'running') { misses = 0; onProgress?.(st); continue; }
        if (++misses >= 5) return { error: st.error || 'Lost contact with the server', unknown: true };   // kurze Aussetzer tolerieren
    }
    return { error: 'The server task is taking unusually long.', unknown: true };
}

/**
 * KI-Inhaltsverzeichnis eines Hefts. source = { driveId } (Datei auf Drive) oder
 * { tempFile } (hochgeladene Temp-PDF). onProgress: { done, total } — total = 0 heisst:
 * Seiten werden noch gerendert. Ergebnis: { pieces:[{title,page,page_end?,composer?,tune?}],
 * pages?, truncated?, evaluated?, cached? } oder { error, unknown? }.
 */
export function analyzeToc(source, opts = {}) {
    const body = { action: 'analyze_toc' };
    if (source?.driveId) body.drive_id = source.driveId;
    else if (source?.tempFile) body.tempFile = source.tempFile;
    else return Promise.resolve({ error: 'No source file' });
    if (opts.massSetting) body.mass_setting = 1;   // KI bestimmt je Stueck den Messteil (mass_part)
    return runServerJob(body, opts);
}
