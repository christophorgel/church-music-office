<?php
/**
 * api/user-restrictions.php — Ausnahmen für Admins (Rechteverwaltung, seit 04.10.2026).
 *
 * Ein Admin kann per Benutzer.Restrictions (JSON) einzelne Dinge NICHT dürfen, z. B. der Assistent:
 *   noDeleteCategories     int[]  Werke dieser Archiv-Kategorien (und ihre Dateien) nicht löschen
 *   noApproveCheckRequests bool   Check Requests nur stellen, nicht genehmigen/zurückgeben
 *   noDeleteServices       bool   keine Termine (Dienste) löschen
 *   noManageUsers          bool   keine Rechte vergeben (Admin, Modul-Zugriffe, Rolle, Ausnahmen),
 *                                 keine Benutzer löschen — sonst könnte er sich die Ausnahmen selbst wegnehmen
 * Für alle Benutzer (auch ohne Admin, z. B. Bulletin-Rolle, seit 06.10.2026):
 *   noEmail                bool   keine Mails über mail-send.php (restrictionGuard('noEmail'))
 *   noAi                   bool   keine KI-Endpunkte api/ai-*.php (restrictionGuard('noAi'))
 * Wer Admin ist und KEINE Ausnahmen hat, ist Superuser (nur der darf Ausnahmen setzen).
 * Geprüft wird immer serverseitig: db-proxy (table-acl.php), check-request-lib.php, app-scores-lib.php.
 * Gelesen wird frisch aus der DB (kein Neu-Login nötig, wenn sich die Ausnahmen ändern).
 */

require_once __DIR__ . '/db.php';
require_once __DIR__ . '/permissions.php';

/** Normalisierte Ausnahmen eines Benutzers. */
function userRestrictions(int $uid): array {
    static $cache = [];
    $empty = normalizeRestrictions(null);
    if ($uid <= 0) return $empty;
    if (!array_key_exists($uid, $cache)) {
        $raw = null;
        try {
            $st = getDB()->prepare("SELECT Restrictions FROM Benutzer WHERE id = ?");
            $st->execute([$uid]);
            $raw = $st->fetchColumn();
        } catch (\Throwable $e) {
            $raw = null;   // Spalte fehlt (Migration 158 nicht gelaufen) → keine Ausnahmen
        }
        $cache[$uid] = normalizeRestrictions($raw);
    }
    return $cache[$uid];
}

/** JSON/Array → normalisierte Ausnahmen (unbekannte Schlüssel fallen weg). */
function normalizeRestrictions($raw): array {
    $d = is_array($raw) ? $raw : (json_decode((string)$raw, true) ?: []);
    return [
        'noDeleteCategories'     => array_values(array_unique(array_filter(array_map('intval', (array)($d['noDeleteCategories'] ?? [])), fn($x) => $x > 0))),
        'noApproveCheckRequests' => !empty($d['noApproveCheckRequests']),
        'noManageUsers'          => !empty($d['noManageUsers']),
        'noDeleteServices'       => !empty($d['noDeleteServices']),
        'noEmail'                => !empty($d['noEmail']),
        'noAi'                   => !empty($d['noAi']),
    ];
}

/** Hat der Benutzer überhaupt Ausnahmen? (Admin ohne Ausnahmen = Superuser) */
function hasRestrictions(array $r): bool {
    return $r['noDeleteCategories'] || $r['noApproveCheckRequests'] || $r['noManageUsers'] || $r['noDeleteServices'] || $r['noEmail'] || $r['noAi'];
}

/**
 * Endpunkt-Sperre für den Session-Benutzer: hat er die Ausnahme $key (noEmail/noAi) → 403 JSON und Ende.
 * Erst nach appSessionStart() + Login-Prüfung aufrufen.
 */
function restrictionGuard(string $key): void {
    $uid = (int)($_SESSION['user']['id'] ?? 0);
    if ($uid > 0 && !empty(userRestrictions($uid)[$key])) {
        http_response_code(403);
        header('Content-Type: application/json');
        die(json_encode(['error' => $key === 'noEmail' ? 'Sending emails is not enabled for your account' : 'AI features are not enabled for your account', 'code' => 'RESTRICTED']));
    }
}

/** Darf $uid das Werk $workId löschen (Kategorie gesperrt?) — reine Ausnahme-Prüfung, Admin-Recht separat. */
function restrictionAllowsWorkDelete(int $uid, int $workId): bool {
    $blocked = userRestrictions($uid)['noDeleteCategories'];
    if (!$blocked || $workId <= 0) return true;
    $st = getDB()->prepare("SELECT CategoryID FROM Works WHERE id = ?");
    $st->execute([$workId]);
    $cat = (int)$st->fetchColumn();
    return !in_array($cat, $blocked, true);
}

/** Benutzer-Spalten, die „Rechte" sind (nur Superuser bzw. Admins ohne noManageUsers ändern sie). */
function rightsColumns(): array {
    return array_merge(PERMISSION_FIELDS, ['AccessRole', 'Restrictions', 'HiddenTabs', 'ForcedTabs']);   // ForcedTabs: Menü immer zeigen (08.11.2026)   // HiddenTabs: Menü je Person (05.11.2026)
}
