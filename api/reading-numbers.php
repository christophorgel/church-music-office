<?php
/**
 * api/reading-numbers.php — Reading Numbers pro Hymnal × liturgischem Tag × Lesejahr.
 *
 * GET                                  → { hymnals, standard_hymnal, hymnal, days[] }
 * GET ?hymnal=ID                       → wie oben, Nummern für dieses Hymnal
 * GET ?action=lookup&litCalId=&cycle=  → { number } für das Standard-Hymnal (Modal-Auto-Pull)
 * POST {action:'upsert', hymnal, litCalId, cycle, value}  → Nummer setzen/leeren
 * POST {action:'standard', hymnal}     → Standard-Hymnal (AppConfig reading_number_hymnal)
 *
 * Cyclische Tage (SUNDAY_OT, MOVEABLE) nutzen Cycle A/B/C; feste Feste (FIXED) Cycle 'ALL'.
 */

require_once __DIR__ . '/endpoint-bootstrap.php';
apiGuard();   // ein unbehandelter Fehler antwortet 500 {"error":"Server error"} und steht im error_log
header('Content-Type: application/json; charset=UTF-8');

require_once __DIR__ . '/app-session.php';
appSessionStart();
if (!isset($_SESSION['user'])) { http_response_code(401); die(json_encode(['error' => 'AUTH_REQUIRED'])); }

require_once __DIR__ . '/db.php';
require_once __DIR__ . '/ws-notify.php';
$pdo = getDB();

const RN_DAY_TYPES = ['SUNDAY_OT', 'MOVEABLE', 'FIXED'];

function rnStandardHymnal(PDO $pdo): int {
    $v = $pdo->query("SELECT `Value` FROM AppConfig WHERE `Key`='reading_number_hymnal' LIMIT 1")->fetchColumn();
    if ($v !== false && $v !== null && (int)$v > 0) return (int)$v;
    // Fallback: "Gather 3", sonst erstes Hymnal
    $g = $pdo->query("SELECT id FROM Hymnals WHERE Name LIKE 'Gather%' ORDER BY id LIMIT 1")->fetchColumn();
    if ($g) return (int)$g;
    return (int)($pdo->query("SELECT id FROM Hymnals ORDER BY id LIMIT 1")->fetchColumn() ?: 0);
}

function rnSetStandard(PDO $pdo, int $hymnalId, string $user): void {
    $upd = $pdo->prepare("UPDATE AppConfig SET `Value`=?, modified_at=NOW(), modified_by=? WHERE `Key`='reading_number_hymnal'");
    $upd->execute([(string)$hymnalId, $user]);
    if ($upd->rowCount() === 0 && !$pdo->query("SELECT 1 FROM AppConfig WHERE `Key`='reading_number_hymnal' LIMIT 1")->fetchColumn()) {
        $pdo->prepare(
            "INSERT INTO AppConfig (`Key`,`Value`,`Type`,`Category`,`Label`,`Description`,created_at,created_by)
             VALUES ('reading_number_hymnal',?,'number','music','Reading Number Hymnal',
                     'Default hymnal for the Reading Numbers in the service modal', NOW(), ?)"
        )->execute([(string)$hymnalId, $user]);
    }
}

$method = $_SERVER['REQUEST_METHOD'];

if ($method === 'GET') {
    $action = $_GET['action'] ?? '';
    $standard = rnStandardHymnal($pdo);

    if ($action === 'lookup') {
        session_write_close();
        $litCalId = (int)($_GET['litCalId'] ?? 0);
        $cycle = strtoupper((string)($_GET['cycle'] ?? ''));
        if ($litCalId <= 0) { echo json_encode(['number' => null]); exit; }
        // Cycle-spezifisch ODER 'ALL' (feste Feste) — beides probieren
        $stmt = $pdo->prepare(
            "SELECT ReadingNumber FROM ReadingNumbers
             WHERE HymnalsID=? AND LiturgicalCalendarID=? AND Cycle IN (?, 'ALL')
             ORDER BY (Cycle='ALL') ASC LIMIT 1"
        );
        $stmt->execute([$standard, $litCalId, $cycle ?: 'A']);
        echo json_encode(['number' => $stmt->fetchColumn() ?: null, 'hymnal' => $standard]);
        exit;
    }

    session_write_close();
    $hymnal = (int)($_GET['hymnal'] ?? 0) ?: $standard;
    $hymnals = $pdo->query("SELECT id, Name FROM Hymnals ORDER BY Name")->fetchAll(PDO::FETCH_ASSOC);

    $ph = implode(',', array_fill(0, count(RN_DAY_TYPES), '?'));
    $stmt = $pdo->prepare(
        "SELECT lc.id, lc.Feast, lc.DateType, lc.DateCode, rn.Cycle, rn.ReadingNumber
         FROM LiturgicalCalendar lc
         LEFT JOIN ReadingNumbers rn ON rn.LiturgicalCalendarID = lc.id AND rn.HymnalsID = ?
         WHERE lc.DateType IN ($ph)
         ORDER BY FIELD(lc.DateType,'MOVEABLE','SUNDAY_OT','FIXED'), lc.id"
    );
    $stmt->execute(array_merge([$hymnal], RN_DAY_TYPES));

    $days = [];
    foreach ($stmt->fetchAll(PDO::FETCH_ASSOC) as $r) {
        $id = (int)$r['id'];
        if (!isset($days[$id])) {
            $days[$id] = [
                'id'       => $id,
                'feast'    => $r['Feast'],
                'dateType' => $r['DateType'],
                'cyclic'   => $r['DateType'] !== 'FIXED',
                'numbers'  => ['A' => '', 'B' => '', 'C' => '', 'ALL' => ''],
            ];
        }
        if ($r['Cycle'] !== null) $days[$id]['numbers'][$r['Cycle']] = (string)($r['ReadingNumber'] ?? '');
    }

    echo json_encode([
        'hymnals'         => array_map(fn($h) => ['id' => (int)$h['id'], 'name' => $h['Name']], $hymnals),
        'standard_hymnal' => $standard,
        'hymnal'          => $hymnal,
        'days'            => array_values($days),
    ], JSON_UNESCAPED_UNICODE);
    exit;
}

if ($method === 'POST') {
    require_once __DIR__ . '/csrf-helper.php';
    CsrfHelper::validateRequest(true);
    $user = (string)($_SESSION['user']['email'] ?? 'admin');

    $input = json_decode(file_get_contents('php://input'), true) ?: [];
    $action = (string)($input['action'] ?? '');

    if ($action === 'standard') {
        $hymnal = (int)($input['hymnal'] ?? 0);
        if ($hymnal <= 0) { http_response_code(400); die(json_encode(['error' => 'hymnal required'])); }
        rnSetStandard($pdo, $hymnal, $user);
        wsNotify('update', 'AppConfig', null);
        echo json_encode(['ok' => true, 'standard_hymnal' => $hymnal]);
        exit;
    }

    if ($action === 'delete_day') {
        // Ganzen liturgischen Tag aus LiturgicalCalendar entfernen (z.B. Duplikate).
        // Sichert die Zeile + alle ReadingNumbers vorab als Backup.
        $litCalId = (int)($input['litCalId'] ?? 0);
        if ($litCalId <= 0) { http_response_code(400); die(json_encode(['error' => 'litCalId required'])); }
        $row = $pdo->prepare("SELECT * FROM LiturgicalCalendar WHERE id=?");
        $row->execute([$litCalId]);
        $rec = $row->fetch(PDO::FETCH_ASSOC);
        if (!$rec) { http_response_code(404); die(json_encode(['error' => 'day not found'])); }
        $rns = $pdo->prepare("SELECT * FROM ReadingNumbers WHERE LiturgicalCalendarID=?");
        $rns->execute([$litCalId]);
        $bkDir = __DIR__ . '/../backups';
        @file_put_contents(
            $bkDir . '/litcal-day-delete-' . $litCalId . '-' . church_file_stamp() . '.json',
            json_encode(['litcal' => $rec, 'reading_numbers' => $rns->fetchAll(PDO::FETCH_ASSOC)], JSON_PRETTY_PRINT | JSON_UNESCAPED_UNICODE)
        );
        $pdo->prepare("DELETE FROM ReadingNumbers WHERE LiturgicalCalendarID=?")->execute([$litCalId]);
        $pdo->prepare("DELETE FROM LiturgicalCalendar WHERE id=?")->execute([$litCalId]);
        wsNotify('delete', 'LiturgicalCalendar', $litCalId);
        echo json_encode(['ok' => true, 'feast' => $rec['Feast']]);
        exit;
    }

    if ($action === 'upsert') {
        $hymnal = (int)($input['hymnal'] ?? 0);
        $litCalId = (int)($input['litCalId'] ?? 0);
        $cycle = strtoupper((string)($input['cycle'] ?? ''));
        $value = trim((string)($input['value'] ?? ''));
        if ($hymnal <= 0 || $litCalId <= 0 || !in_array($cycle, ['A', 'B', 'C', 'ALL'], true)) {
            http_response_code(400); die(json_encode(['error' => 'hymnal, litCalId, valid cycle required']));
        }
        if ($value === '') {
            $pdo->prepare("DELETE FROM ReadingNumbers WHERE HymnalsID=? AND LiturgicalCalendarID=? AND Cycle=?")
                ->execute([$hymnal, $litCalId, $cycle]);
        } else {
            $pdo->prepare(
                "INSERT INTO ReadingNumbers (HymnalsID, LiturgicalCalendarID, Cycle, ReadingNumber, modified_by)
                 VALUES (?,?,?,?,?)
                 ON DUPLICATE KEY UPDATE ReadingNumber=VALUES(ReadingNumber), modified_at=NOW(), modified_by=VALUES(modified_by)"
            )->execute([$hymnal, $litCalId, $cycle, $value, $user]);
        }
        echo json_encode(['ok' => true]);
        exit;
    }

    http_response_code(400);
    echo json_encode(['error' => 'unknown action']);
    exit;
}

http_response_code(405);
echo json_encode(['error' => 'Method not allowed']);
