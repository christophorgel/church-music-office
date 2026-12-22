/**
 * /src/components/signature-image.js — Unterschrift aus einem hochgeladenen Bild (05.11.2026).
 *
 * Für Timesheets/Check Requests (Desktop und Handy-App): Foto oder Scan der Unterschrift auf Papier, oder ein
 * fertiges PNG. Macht daraus dasselbe Format wie das Zeichenfeld (SignaturePad.toDataURL): PNG mit
 * transparentem Hintergrund, auf die Unterschrift zugeschnitten, unter dem Server-Limit (tsCheckSignatureImage,
 * ~400 KB als data:-URL).
 *   const png = await signatureFromFile(file);   // 'data:image/png;base64,…' oder Error mit Text für den Nutzer
 */

const MAX_DATA_URL = 380000;   // Server lehnt > 400000 Zeichen ab

function loadImage(file) {
    return new Promise((resolve, reject) => {
        const url = URL.createObjectURL(file);
        const img = new Image();
        img.onload = () => resolve({ img, url });
        img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('This image cannot be read. Please use a JPG or PNG photo of your signature.')); };
        img.src = url;
    });
}

/** Ein Durchgang: Bild auf maxSide verkleinern, Papier entfernen, zuschneiden. null = keine Unterschrift gefunden. */
function process(img, maxSide) {
    const scale = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight));
    const w = Math.max(1, Math.round(img.naturalWidth * scale));
    const h = Math.max(1, Math.round(img.naturalHeight * scale));
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(img, 0, 0, w, h);
    const data = ctx.getImageData(0, 0, w, h);
    const p = data.data;
    const lum = (i) => 0.299 * p[i] + 0.587 * p[i + 1] + 0.114 * p[i + 2];

    // Papierhelligkeit: Median der deckenden Randpixel (Foto: grau-weißes Papier; PNG: oft schon transparent)
    const border = [];
    const take = (x, y) => { const i = (y * w + x) * 4; if (p[i + 3] > 200) border.push(lum(i)); };
    for (let x = 0; x < w; x += Math.max(1, Math.floor(w / 200))) { take(x, 0); take(x, h - 1); }
    for (let y = 0; y < h; y += Math.max(1, Math.floor(h / 200))) { take(0, y); take(w - 1, y); }
    border.sort((a, b) => a - b);
    const paper = border.length ? border[Math.floor(border.length / 2)] : 255;
    const cut = paper * 0.72;            // dunkler als das → Tinte
    const soft = Math.max(12, paper * 0.18);   // weicher Übergang an den Strichkanten

    let minX = w, minY = h, maxX = -1, maxY = -1;
    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            const i = (y * w + x) * 4;
            if (p[i + 3] < 10) { p[i + 3] = 0; continue; }
            const l = lum(i);
            const a = l >= cut ? 0 : Math.min(1, (cut - l) / soft);
            p[i + 3] = Math.round(p[i + 3] * a);
            if (p[i + 3] > 40) {
                if (x < minX) minX = x; if (x > maxX) maxX = x;
                if (y < minY) minY = y; if (y > maxY) maxY = y;
            }
        }
    }
    if (maxX < 0) return null;
    ctx.putImageData(data, 0, 0);
    const pad = 6;
    minX = Math.max(0, minX - pad); minY = Math.max(0, minY - pad);
    maxX = Math.min(w - 1, maxX + pad); maxY = Math.min(h - 1, maxY + pad);
    const out = document.createElement('canvas');
    out.width = maxX - minX + 1; out.height = maxY - minY + 1;
    out.getContext('2d').drawImage(c, minX, minY, out.width, out.height, 0, 0, out.width, out.height);
    return out.toDataURL('image/png');
}

export async function signatureFromFile(file) {
    if (!file) throw new Error('Please choose a picture of your signature.');
    if (file.type && !/^image\//.test(file.type)) throw new Error('Please choose an image (JPG or PNG) of your signature.');
    const { img, url } = await loadImage(file);
    try {
        for (const side of [1400, 1000, 700, 500]) {
            const png = process(img, side);
            if (png === null) throw new Error('No signature found in this picture. Please sign on white paper with a dark pen and take the photo straight from above.');
            if (png.length <= MAX_DATA_URL) return png;
        }
        throw new Error('This picture is too large. Please crop it to just your signature and try again.');
    } finally {
        URL.revokeObjectURL(url);
    }
}

/**
 * Upload an einem Unterschriften-Dialog anbringen: Datei wählen → Bild statt Zeichenfeld zeigen.
 * @param {{input: HTMLInputElement, canvas: HTMLElement, preview: HTMLElement, onError: (msg: string) => void, onReset?: () => void}} o
 *        preview: Container mit einem <img>; er ersetzt das Zeichenfeld, solange ein Bild gewählt ist.
 * @returns {{readonly image: string|null, reset: () => void}}
 */
export function attachSignatureUpload({ input, canvas, preview, onError, onReset }) {
    let uploaded = null;
    input.addEventListener('change', async () => {
        const file = input.files?.[0];
        input.value = '';
        if (!file) return;
        try {
            uploaded = await signatureFromFile(file);
            preview.querySelector('img').src = uploaded;
            preview.hidden = false;
            canvas.hidden = true;
        } catch (e) { onError(e.message || String(e)); }
    });
    return {
        get image() { return uploaded; },
        reset() { uploaded = null; preview.hidden = true; canvas.hidden = false; onReset?.(); },
    };
}
