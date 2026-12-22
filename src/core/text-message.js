/**
 * /src/core/text-message.js — Textnachricht (iMessage/SMS) über die Nachrichten-App des Geräts (seit 21.11.2026).
 * Ein Link „sms:" öffnet Nachrichten auf iPhone/Mac (bzw. die SMS-App auf Android) mit Empfänger und
 * vorbereitetem Text; gesendet wird dort mit dem eigenen Konto — als iMessage, wenn der Empfänger ein
 * iPhone hat, sonst als SMS. Die App selbst verschickt nichts (Stufe 2 = SMS-Dienst, siehe Todo).
 * Importiert nichts, damit node-Tests das Modul laden können.
 */

/** „+1 (626) 533-0133“ → „+16265330133“; 10 Ziffern = US-Nummer; leer, wenn keine brauchbare Nummer. */
export function phoneForText(raw) {
    let d = String(raw ?? "").replace(/\D/g, "");
    if (d.length === 10) d = "1" + d;
    if (d.length < 11 || d.length > 15) return "";
    return "+" + d;
}

/** Apple-Geräte trennen den Text mit „&body=", Android mit „?body=". */
function isApple(ua) {
    return /iPhone|iPad|iPod|Macintosh|Mac OS X/i.test(ua || (typeof navigator !== "undefined" ? navigator.userAgent : ""));
}

/** sms:-Link mit Nummer und (optional) vorbereitetem Text; leer ohne Nummer. */
export function smsHref(phone, body = "", ua) {
    const num = phoneForText(phone);
    if (!num) return "";
    if (!body) return `sms:${num}`;
    return `sms:${num}${isApple(ua) ? "&" : "?"}body=${encodeURIComponent(body)}`;
}

/** Nachrichten-App mit dem Text öffnen. Gibt false zurück, wenn die Nummer fehlt. */
export function openText(phone, body = "") {
    const href = smsHref(phone, body);
    if (!href) return false;
    const a = document.createElement("a");
    a.href = href;
    a.rel = "noopener";
    a.style.display = "none";
    document.body.appendChild(a);
    a.click();
    a.remove();
    return true;
}
