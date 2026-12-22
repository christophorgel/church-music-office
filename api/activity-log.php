<?php
/**
 * api/activity-log.php — ein Eintrag in _activity_log je Schreibvorgang (18.10.2026, Lücken des Verlaufs I-60).
 *
 * Bisher schrieb nur db-proxy (und ein paar Endpunkte mit eigenem INSERT) ins Log; alle anderen Wege, die Dienste
 * oder Works ändern (iPad-App, Wedding-Portal, Rehearsal-Autofill, Concerts, Timesheets …), fehlten im Verlauf
 * (api/record-history-lib.php), und dessen "before"-Wert danach war veraltet. Jetzt rufen alle diese Wege
 * churchActivityLog() nach dem erfolgreichen Schreiben auf.
 *
 *  - $fields: nur die tatsächlich geschriebenen Spalten mit ihrem NEUEN Wert (wie db-proxy). Schlüssel, die nach
 *    Passwort/Token/Geheimnis aussehen, fallen weg (activityLogFields()).
 *  - $actor: ['id' => Benutzer-ID|null, 'email' => Login|Kennung]. Ohne Angabe der Benutzer der Sitzung.
 *    Kennungen ohne Benutzer: 'wedding-portal' (das Brautpaar), 'system:<skript>' (Cron/CLI).
 *  - $via: woher der Schreibvorgang kam ('ipad', 'wedding-portal', 'rehearsal-autofill' …); steht als `_via`
 *    in fields_json. Felder mit "_" vorn sind keine Spalten — der Verlauf zeigt sie nicht als Änderung.
 *
 * Ein Fehler beim Loggen bricht den Schreibvorgang nie ab (error_log). ts = NOW() der Datenbank (Europe/Berlin),
 * wie bisher; record-history-lib rechnet um.
 */

/** Schlüssel, die nie ins Log gehören (Dienste/Works haben keine — Vorsicht für alle anderen Tabellen). */
const ACTIVITY_LOG_SECRET_RE = '/passw|token|secret/i';

/** Die zu loggenden Felder: ohne Geheimnis-Schlüssel, `_via` angehängt. null bleibt null (Löschen ohne Felder). */
function activityLogFields(?array $fields, ?string $via = null): ?array {
    if ($fields === null && $via === null) return null;
    $out = [];
    foreach ($fields ?? [] as $k => $v) {
        if (preg_match(ACTIVITY_LOG_SECRET_RE, (string)$k)) continue;
        $out[$k] = $v;
    }
    if ($via !== null && $via !== '') $out['_via'] = $via;
    return $out;
}

/** Der Benutzer der Sitzung als Akteur; ohne Sitzung auf der Kommandozeile (Cron, Skript) 'system:<skript>'. */
function activityLogSessionActor(): array {
    if (!empty($_SESSION['user'])) return ['id' => $_SESSION['user']['id'] ?? null, 'email' => $_SESSION['user']['email'] ?? null];
    if (PHP_SAPI === 'cli') return ['id' => null, 'email' => 'system:' . basename((string)($_SERVER['argv'][0] ?? 'cli'), '.php')];
    return ['id' => null, 'email' => null];
}

/** Akteur eines iPad-/Token-Benutzers (appAuthRequire()). */
function activityLogAppActor(array $user): array {
    return ['id' => $user['id'] ?? null, 'email' => $user['email'] ?? null];
}

function churchActivityLog(PDO $pdo, string $action, string $table, ?int $recordId, ?array $fields = null, ?array $actor = null, ?string $via = null): void {
    try {
        $actor = $actor ?? activityLogSessionActor();
        $logged = activityLogFields($fields, $via);
        $pdo->prepare(
            "INSERT INTO _activity_log (user_id, user_email, action, table_name, record_id, ip, fields_json)
             VALUES (?, ?, ?, ?, ?, ?, ?)"
        )->execute([
            isset($actor['id']) && (int)$actor['id'] > 0 ? (int)$actor['id'] : null,
            isset($actor['email']) && $actor['email'] !== '' ? (string)$actor['email'] : null,
            $action,
            $table,
            $recordId,
            PHP_SAPI === 'cli' ? null : ($_SERVER['REMOTE_ADDR'] ?? null),
            $logged ? json_encode($logged, JSON_UNESCAPED_UNICODE) : null,
        ]);
    } catch (\Throwable $e) {
        error_log("[activity-log] $action $table #$recordId: " . $e->getMessage());   // Log darf den Schreibvorgang nicht kippen
    }
}

/** Ein Eintrag je Datensatz mit denselben Feldern (Sammel-Updates mit bekannten IDs). */
function churchActivityLogMany(PDO $pdo, string $action, string $table, array $recordIds, ?array $fields = null, ?array $actor = null, ?string $via = null): void {
    foreach (array_unique(array_map('intval', $recordIds)) as $id) {
        if ($id > 0) churchActivityLog($pdo, $action, $table, $id, $fields, $actor, $via);
    }
}
