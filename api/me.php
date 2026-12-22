<?php
/**
 * api/me.php — Der EIGENE Benutzer-Datensatz des eingeloggten Users.
 *
 * Liest genau die eigene Zeile (per Session-ID) — keine ACL-Abhängigkeit, kein
 * Voll-Tabellen-Read. Sensible Felder werden entfernt.
 *
 * Antwort: das Benutzer-Objekt (inkl. id, Vorname, Nachname, Kantor, Section Leader …)
 */

require_once __DIR__ . '/endpoint-bootstrap.php';
apiGuard();   // ein unbehandelter Fehler antwortet 500 {"error":"Server error"} und steht im error_log
header('Content-Type: application/json; charset=UTF-8');

require_once __DIR__ . '/app-session.php';
appSessionStart();
if (!isset($_SESSION['user'])) { http_response_code(401); die(json_encode(['error' => 'AUTH_REQUIRED'])); }

require_once __DIR__ . '/db.php';
$pdo = getDB();

$id = (int)($_SESSION['user']['id'] ?? 0);
if (!$id) { echo json_encode(null); exit; }

$stmt = $pdo->prepare("SELECT * FROM Benutzer WHERE id = ? LIMIT 1");
$stmt->execute([$id]);
$u = $stmt->fetch(PDO::FETCH_ASSOC);
if (!$u) { echo json_encode(null); exit; }

// Sensible Felder raus
foreach (['Passwort', 'ResetToken', 'ResetTokenExpires', 'CalendarToken'] as $f) {
    unset($u[$f]);
}

// Bequeme Aliase für die Mobile-Module (Spalten mit Leerzeichen)
$u['SectionLeader'] = (int)($u['Section Leader'] ?? 0) === 1;
$u['BenutzerID']    = (int)$u['id'];
// Chöre, die die Person leitet (ChoirStaff, z. B. director) — für „meine Dienste" in der Handy-App (05.11.2026).
// ChoirStaff ist über db-proxy nur für Admins lesbar, deshalb hier die eigenen Zeilen.
try {
    $cs = $pdo->prepare("SELECT ChoirID, Function FROM ChoirStaff WHERE BenutzerID = ?");
    $cs->execute([$id]);
    $u['StaffChoirs'] = array_map(fn($r) => ['choirId' => (int)$r['ChoirID'], 'function' => (string)($r['Function'] ?? '')], $cs->fetchAll(PDO::FETCH_ASSOC));
} catch (Throwable $e) { $u['StaffChoirs'] = []; }
// Chöre mit Übungsseite (Practice) — dann zeigt die Handy-App den Knopf „Practice" (api/practice-open.php)
try {
    require_once __DIR__ . '/practice-lib.php';
    // Mitglied ODER Chorleiter (ChoirStaff) — Chorleiter sehen die Seite ihres Chors
    $pc = ppChoirsForUser($pdo, $id) ?: ppStaffChoirsForUser($pdo, $id);
    $u['PracticeChoirs'] = array_map(fn($c) => (string)$c['Name'], $pc);
} catch (Throwable $e) { $u['PracticeChoirs'] = []; }

echo json_encode($u, JSON_UNESCAPED_UNICODE);
