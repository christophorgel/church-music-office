/**
 * /modules/Settings/Practice/Practice.js — Menü „Practice": lädt die Übungsseite (api/practice-open.php stellt
 * einen frischen, kurz gültigen persönlichen Link aus und leitet weiter). Idempotent: jedes Öffnen lädt neu.
 */
export default async function init() {
    const frame = document.getElementById('practiceFrame');
    if (!frame) return;
    frame.src = '/api/practice-open.php?ts=' + Date.now();
}
