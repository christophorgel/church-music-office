<?php
/**
 * api/meeting-templates.php — Wiederkehrende Meetings (Settings → Recurring Services, Mode 'meeting')
 * als echte Zeilen in `Meetings` anlegen, damit Year Calendar, App und PDF sie ohne Sonderlogik
 * sehen. Die Termine rechnet der Browser (src/core/meeting-templates.js — dieselbe Saison-Logik wie
 * der PlanGenerator); hier wird nur abgeglichen.
 *
 * POST {template_id, until, dates: [YYYY-MM-DD…], rebuild} — ab heute in der Pfarrei (church_today())
 *   rebuild=false: nur Termine nach MeetingsUntil anlegen (Horizont verlaengern). Einzeln
 *                  geaenderte und einzeln geloeschte (Skipped) Termine bleiben, wie sie sind.
 *   rebuild=true:  Vorlage geaendert → kuenftige Termine bekommen Titel/Uhrzeit/Notiz der Vorlage,
 *                  Termine, die nicht mehr passen, entfallen, fehlende kommen dazu.
 *   Vorlage inaktiv, geloescht oder kein Meeting → alle kuenftigen Termine der Vorlage entfernen.
 * POST {template_id, remove: true} → kuenftige Termine entfernen (vor dem Loeschen der Vorlage).
 * Vergangene Termine bleiben immer stehen.
 */
declare(strict_types=1);
require_once __DIR__ . '/security-headers.php';
header('Content-Type: application/json; charset=UTF-8');

require_once __DIR__ . '/app-session.php';
appSessionStart();
if (!isset($_SESSION['user'])) {
    http_response_code(401);
    die(json_encode(['error' => 'Not authenticated', 'code' => 'AUTH_REQUIRED']));
}
if ($_SERVER['REQUEST_METHOD'] !== 'POST') {
    http_response_code(405);
    die(json_encode(['error' => 'POST only']));
}
require_once __DIR__ . '/csrf-helper.php';
CsrfHelper::validateRequest(true);
require_once __DIR__ . '/table-acl.php';
if (!aclIsAdmin()) {
    http_response_code(403);
    die(json_encode(['error' => 'Admin permission required']));
}
require_once __DIR__ . '/db.php';

$fail = function (int $code, string $msg): never {
    http_response_code($code);
    die(json_encode(['error' => $msg]));
};
$isDate = fn($d) => is_string($d) && preg_match('/^\d{4}-\d{2}-\d{2}$/', $d) && checkdate((int)substr($d, 5, 2), (int)substr($d, 8, 2), (int)substr($d, 0, 4));

$in  = json_decode((string)file_get_contents('php://input'), true) ?: [];
$tid = (int)($in['template_id'] ?? 0);
if ($tid <= 0) $fail(400, 'template_id required');

// Ab heute in der Pfarrei (APP_TIMEZONE); was der Browser als „from" schickt, zaehlt nicht.
$from = church_today();

$pdo = getDB();
$by  = mb_substr((string)($_SESSION['user']['email'] ?? 'recurring-meeting'), 0, 64);
$st  = $pdo->prepare("SELECT id, Name, Mode, Active, Time, MeetingEndTime, Bemerkung, MeetingsUntil, MeetingOwner, MeetingSharedWith FROM ServiceTemplates WHERE id = ?");
$st->execute([$tid]);
$tpl = $st->fetch(PDO::FETCH_ASSOC) ?: null;

$removeFuture = function () use ($pdo, $tid, $from): int {
    $del = $pdo->prepare("DELETE FROM Meetings WHERE TemplateID = ? AND Day >= ?");
    $del->execute([$tid, $from]);
    $pdo->prepare("UPDATE ServiceTemplates SET MeetingsUntil = NULL WHERE id = ?")->execute([$tid]);
    return $del->rowCount();
};

if (!empty($in['remove']) || !$tpl || ($tpl['Mode'] ?? '') !== 'meeting' || !(int)$tpl['Active']) {
    echo json_encode(['ok' => true, 'removed' => $removeFuture(), 'added' => 0]);
    exit;
}

$until = (string)($in['until'] ?? '');
if (!$isDate($until) || $until < $from || $until > church_day_modify($from, '+4 years')) $fail(400, 'Invalid until');
$dates = [];
foreach ((array)($in['dates'] ?? []) as $d) {
    if ($isDate($d) && $d >= $from && $d <= $until) $dates[$d] = true;
}
if (count($dates) > 1000) $fail(400, 'Too many dates');
$rebuild = !empty($in['rebuild']);

$title = mb_substr(trim((string)$tpl['Name']) ?: 'Meeting', 0, 255);
$time  = $tpl['Time'] ? substr((string)$tpl['Time'], 0, 5) : null;
$end   = $tpl['MeetingEndTime'] ? substr((string)$tpl['MeetingEndTime'], 0, 5) : null;   // z. B. Bulletin Review 9:30–11:30
$note  = trim((string)($tpl['Bemerkung'] ?? '')) ?: null;
// Wer die Serie sieht: Ersteller der Vorlage + „Shared with" der Vorlage (aclMeetingVisible)
$owner  = (int)($tpl['MeetingOwner'] ?? 0) ?: (int)($_SESSION['user']['id'] ?? 0) ?: null;
$shared = trim((string)($tpl['MeetingSharedWith'] ?? '')) ?: null;

$ex = $pdo->prepare("SELECT id, Day FROM Meetings WHERE TemplateID = ? AND Day >= ?");
$ex->execute([$tid, $from]);
$existing = [];
foreach ($ex->fetchAll(PDO::FETCH_ASSOC) as $r) $existing[substr((string)$r['Day'], 0, 10)] = (int)$r['id'];

$added = $removed = $updated = 0;
$pdo->beginTransaction();
try {
    if ($rebuild) {
        $del = $pdo->prepare("DELETE FROM Meetings WHERE id = ?");
        $upd = $pdo->prepare("UPDATE Meetings SET Title = ?, Time = ?, EndTime = ?, Note = ?, Owner = ?, SharedWith = ?, modified_at = NOW(), modified_by = ? WHERE id = ?");
        foreach ($existing as $day => $mid) {
            if (!isset($dates[$day])) { $del->execute([$mid]); $removed++; unset($existing[$day]); continue; }
            $upd->execute([$title, $time, $end, $note, $owner, $shared, $by, $mid]);
            $updated++;
        }
    }
    // Ohne rebuild nur jenseits des bisherigen Horizonts — sonst kaemen einzeln geloeschte zurueck
    $since = $from;
    $prev  = substr((string)($tpl['MeetingsUntil'] ?? ''), 0, 10);
    if (!$rebuild && $prev !== '' && $prev >= $from) $since = church_day_modify($prev, '+1 day');
    $ins = $pdo->prepare("INSERT INTO Meetings (Day, Time, EndTime, Title, Note, TemplateID, Owner, SharedWith, created_at, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NOW(), ?)");
    foreach (array_keys($dates) as $day) {
        if ($day < $since || isset($existing[$day])) continue;
        $ins->execute([$day, $time, $end, $title, $note, $tid, $owner, $shared, $by]);
        $added++;
    }
    $pdo->prepare("UPDATE ServiceTemplates SET MeetingsUntil = ? WHERE id = ?")->execute([$until, $tid]);
    $pdo->commit();
} catch (Throwable $e) {
    $pdo->rollBack();
    error_log('[meeting-templates] ' . $e->getMessage());
    $fail(500, 'Could not update the meetings');
}
echo json_encode(['ok' => true, 'added' => $added, 'removed' => $removed, 'updated' => $updated]);
