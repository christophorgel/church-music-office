<?php
/**
 * api/my-scores.php — Gescopte Messen-/Noten-Liste der iPad-App
 * (IPAD-APP-PLAN.md A3, API-Vertrag §3). GET, Bearer.
 *
 * Dienste ab heute, bei denen ich Kantor bin ODER mein Chor singt
 * (Admin: alle). Pro Dienst: ServiceScores (Rolle passend) + Chorsätze
 * der ChoirPiece1–7 (nur Chor-Rolle). Der Client filtert NICHT nach Rechten.
 */

require_once __DIR__ . '/security-headers.php';
header('Content-Type: application/json; charset=UTF-8');

if ($_SERVER['REQUEST_METHOD'] !== 'GET') {
    http_response_code(405);
    die(json_encode(['error' => 'Method not allowed']));
}

require_once __DIR__ . '/db.php';
require_once __DIR__ . '/app-auth-helper.php';
require_once __DIR__ . '/app-scores-lib.php';

try {
    $pdo = getDB();
    $user = appAuthRequire($pdo);
    $isAdmin = appIsAdmin($user);

    // ?include=past → zusätzlich vergangene Dienste DESSELBEN akademischen Jahres
    // (ab 1. Juli) bis heute. Sonst: nur ab heute.
    $includePast = isset($_GET['include'])
        && in_array('past', array_map('trim', explode(',', (string)$_GET['include'])), true);
    $fromDate = $includePast ? appAcademicYearStart() : null;

    $typeMeta = appServiceTypeMetaMap($pdo);
    $rows     = appScopedServices($pdo, $user, $fromDate);
    $planned  = appPlannedSongsForDienste($pdo, $rows);   // geplantes Programm (auch ohne PDF)
    // Admin: WER ist pro Dienst abwesend (approved + pending). Nicht-Admins erhalten
    // das Feld nicht → die App zeigt dort den „Request Absence"-Button.
    $absences = $isAdmin ? appAbsencesForDienste($pdo, $rows) : [];
    // Server-autoritatives hasChoir: true, wenn eine Chorgruppe (ServiceChoirs)
    // zugeordnet ist → steuert in der App die Absence-Buttons (exakt statt heuristisch).
    $choirAssigned = appChoirAssignedForDienste($pdo, $rows);
    $services = [];
    foreach ($rows as $dienst) {
        $card = appServiceCard($dienst, $typeMeta)
            + ['hasChoir' => isset($choirAssigned[(int)$dienst['id']])]
            + ['plannedSongs' => $planned[(int)$dienst['id']] ?? []]
            + ['files' => appServiceFiles($pdo, $dienst, $isAdmin, appIsOrganist($user))];
        if ($isAdmin) {
            $card['absences'] = $absences[(int)$dienst['id']] ?? [];
        }
        $services[] = $card;
    }

    echo json_encode(['services' => $services, 'isAdmin' => $isAdmin], JSON_UNESCAPED_UNICODE);
} catch (\Throwable $e) {
    error_log('[my-scores] ' . $e->getMessage());
    http_response_code(500);
    echo json_encode(['error' => 'Server error']);
}
