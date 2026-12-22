<?php
/**
 * api/reimbursement-finalize-lib.php — Buchungsdatum-Regel der Check Requests (reimbBookingDate).
 *
 * Bis 18.10.2026 stand hier auch das Finalize der alten „Reimbursement"-Entwürfe gegen das alte
 * Budget (BudgetSubCategory). Check Requests laufen seit 30.09.2026 über api/check-request-lib.php,
 * das beim Genehmigen je Position eine BudgetItems-Zeile (BudgetLineID) anlegt und dafür diese
 * Datumsregel benutzt.
 */

require_once __DIR__ . '/db.php';

require_once __DIR__ . '/env-loader.php';
define('REIMB_PARISH_TZ', church_identity()['tz']);   // Zeitzone der Pfarrei (Instanz-.env APP_TIMEZONE)

/**
 * Buchungsdatum für die laufende Saison (wie budget-shared.js → bookingDate):
 * Kaufdatum vor dem 1. Juli des aktuellen akademischen Jahres → heute, sonst das Kaufdatum.
 * @return array{date:string, note:string}
 */
function reimbBookingDate(string $purchase, ?string $today = null): array {
    $now = new DateTime($today ?? 'now', new DateTimeZone(REIMB_PARISH_TZ));
    $todayStr = $now->format('Y-m-d');
    $startYear = (int)$now->format('n') >= 7 ? (int)$now->format('Y') : (int)$now->format('Y') - 1;
    $since = sprintf('%04d-07-01', $startYear);
    $purchase = substr($purchase, 0, 10);
    if ($purchase !== '' && $purchase < $since) {
        return ['date' => $todayStr, 'note' => "Purchased $purchase, booked to the $startYear/" . ($startYear + 1) . ' season'];
    }
    return ['date' => $purchase !== '' ? $purchase : $todayStr, 'note' => ''];
}
