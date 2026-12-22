<?php
/**
 * api/choir-anthems.php — Chorstueck je Dienst (aufgeloestes Label) fuer einen Datumsbereich.
 *
 * Das Chorstueck einer Messe steht im Feld „Choir Anthem (after Communion)" = Dienste.PostCommunionAnthem
 * (seit 21.11.2026; vorher das Choir-Werk im Offertory — der Anthem ist wieder nach der Kommunion). Fuer den Chorplan-PDF braucht
 * das Frontend nur das Label; die komplette Works-Tabelle zu laden (>7000 Zeilen × ~80 Spalten)
 * waere dafuer unverhaeltnismaessig.
 *
 * Label-Format wie überall in der App (vgl. createWorkLabel in ModalLayoutRenderer.js):
 *   "Titel – Vorname Nachname", mehrere Komponisten mit " · " verbunden
 *   (ComposerID + AdditionalComposers).
 *
 * GET ?from=YYYY-MM-DD&to=YYYY-MM-DD  → { "<DiensteID>": "Titel – Komponist", … }
 */

require_once __DIR__ . '/endpoint-bootstrap.php';
apiGuard();   // ein unbehandelter Fehler antwortet 500 {"error":"Server error"} und steht im error_log
header('Content-Type: application/json; charset=UTF-8');

require_once __DIR__ . '/app-session.php';
appSessionStart();
if (!isset($_SESSION['user'])) { http_response_code(401); die(json_encode(['error' => 'AUTH_REQUIRED'])); }

if ($_SERVER['REQUEST_METHOD'] !== 'GET') {
    http_response_code(405);
    die(json_encode(['error' => 'Method not allowed']));
}

require_once __DIR__ . '/db.php';
session_write_close();

$isDate = fn($v) => is_string($v) && preg_match('/^\d{4}-\d{2}-\d{2}$/', $v) === 1;
$from = $_GET['from'] ?? '';
$to   = $_GET['to']   ?? '';
if (!$isDate($from) || !$isDate($to)) {
    http_response_code(400);
    die(json_encode(['error' => 'from/to required as YYYY-MM-DD']));
}

$pdo = getDB();

$stmt = $pdo->prepare(
    "SELECT d.id, w.Title, w.ComposerID, w.AdditionalComposers
     FROM Dienste d
     JOIN Works w ON w.id = d.PostCommunionAnthem
     WHERE d.Datum BETWEEN ? AND ? AND d.PostCommunionAnthem > 0"
);
$stmt->execute([$from, $to]);
$rows = $stmt->fetchAll(PDO::FETCH_ASSOC);

/** AdditionalComposers (Migration 029): JSON-Array, JSON-String oder Komma-Liste → ID-Liste. */
function caParseComposerIds($v): array {
    if (!is_string($v) || trim($v) === '') return [];
    $v = trim($v);
    if ($v[0] === '[') {
        $decoded = json_decode($v, true);
        return is_array($decoded) ? array_values(array_filter(array_map('strval', $decoded), fn($s) => $s !== '')) : [];
    }
    return array_values(array_filter(array_map('trim', explode(',', $v)), fn($s) => $s !== ''));
}

// Komponisten-IDs aller beteiligten Werke einsammeln → EINE Namens-Abfrage.
$idsByRow = [];
$allIds = [];
foreach ($rows as $i => $r) {
    $ids = [];
    if (!empty($r['ComposerID'])) $ids[] = (string)$r['ComposerID'];
    foreach (caParseComposerIds($r['AdditionalComposers'] ?? null) as $extra) {
        if (!in_array($extra, $ids, true)) $ids[] = $extra;
    }
    $idsByRow[$i] = $ids;
    foreach ($ids as $id) $allIds[$id] = true;
}

$nameById = [];
if ($allIds) {
    $ids = array_keys($allIds);
    $ph = implode(',', array_fill(0, count($ids), '?'));
    $cs = $pdo->prepare("SELECT id, FirstName, LastName FROM Composer WHERE id IN ($ph)");
    $cs->execute($ids);
    foreach ($cs->fetchAll(PDO::FETCH_ASSOC) as $c) {
        $name = trim(($c['FirstName'] ?? '') . ' ' . ($c['LastName'] ?? ''));
        if ($name !== '') $nameById[(string)$c['id']] = $name;
    }
}

$out = [];
foreach ($rows as $i => $r) {
    $title = trim((string)($r['Title'] ?? ''));
    if ($title === '') continue;
    $names = array_values(array_filter(array_map(fn($id) => $nameById[$id] ?? '', $idsByRow[$i])));
    $out[(string)$r['id']] = $names ? $title . ' – ' . implode(' · ', $names) : $title;
}

echo json_encode($out, JSON_UNESCAPED_UNICODE);
