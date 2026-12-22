<?php
/**
 * api/license-report-lib.php — rules behind api/license-report.php (weekly license report,
 * Insights → Licensing). The id and time helpers are pure, the two write functions take a PDO,
 * so both are testable from the CLI: scripts/tests/test-license-report-api.php.
 */

/** Upper bound for one request. A reporting week holds a few dozen services at most. */
const LICENSE_REPORT_MAX_IDS = 500;

/**
 * Service ids from the request: positive integers, each once, in the given order.
 * Anything else (strings, floats, nested arrays, zero, negatives) is dropped.
 *
 * @return int[]
 */
function licenseReportIds($raw): array {
    if (!is_array($raw)) return [];
    $ids = [];
    foreach ($raw as $v) {
        if (is_string($v) && ctype_digit($v)) $v = (int)$v;
        if (!is_int($v) || $v <= 0) continue;
        $ids[$v] = true;
        if (count($ids) >= LICENSE_REPORT_MAX_IDS) break;
    }
    return array_keys($ids);
}

/**
 * Now in the parish time zone as [date, datetime, time]. The server clock is UTC, the reporting
 * day and the stamp are parish local time.
 *
 * @return array{0:string,1:string,2:string}  'Y-m-d', 'Y-m-d H:i:s', 'H:i'
 */
function licenseReportNow(string $tz, ?DateTimeInterface $now = null): array {
    $utc = $now ? DateTimeImmutable::createFromInterface($now) : new DateTimeImmutable('now');   // parish-time-ok: parish wall time until the storage PR converts these columns
    $local = $utc->setTimezone(new DateTimeZone($tz));
    return [$local->format('Y-m-d'), $local->format('Y-m-d H:i:s'), $local->format('H:i')];
}

/**
 * Stamps the services as reported and fixes their livestream value (see below). Skipped:
 * services already stamped (their stamp stays) and
 * services that have not taken place in the parish yet, the same rule the report counts by:
 * dated before today, or today with a start time that has passed (or no time).
 *
 * @param int[] $ids
 * @param string $today    parish date, 'Y-m-d'
 * @param string $nowTime  parish time, 'H:i'
 * @param string $stamp    parish date and time, 'Y-m-d H:i:s'
 * @return int[] ids that were stamped
 */
function licenseReportMark(PDO $pdo, array $ids, string $today, string $nowTime, string $stamp, string $user): array {
    if (!$ids) return [];
    $in = implode(',', array_fill(0, count($ids), '?'));
    $sel = $pdo->prepare(
        "SELECT id FROM Dienste
          WHERE id IN ($in) AND ReportedAt IS NULL
            AND (Datum < ? OR (Datum = ? AND (Uhrzeit IS NULL OR Uhrzeit = '' OR SUBSTR(Uhrzeit, 1, 5) <= ?)))
          ORDER BY id"
    );
    $sel->execute([...$ids, $today, $today, $nowTime]);
    $open = array_map('intval', $sel->fetchAll(PDO::FETCH_COLUMN));
    if (!$open) return [];

    // A service without a livestream value of its own follows its service type. The value is
    // written down with the mark, so a later change of the type default does not rewrite what
    // was reported. A service without a type is a Mass (type 1), as everywhere else.
    $in = implode(',', array_fill(0, count($open), '?'));
    $upd = $pdo->prepare(
        "UPDATE Dienste
            SET Livestreamed = COALESCE(Livestreamed,
                    (SELECT t.LivestreamDefault FROM ServiceTypes t WHERE t.id = COALESCE(NULLIF(Dienste.Auswahl, 0), 1)), 0),
                ReportedAt = ?, modified_at = NOW(), modified_by = ?
          WHERE id IN ($in) AND ReportedAt IS NULL"
    );
    $upd->execute([$stamp, $user, ...$open]);
    return $open;
}

/** Clears the stamp of one service. True when a stamp was removed. */
function licenseReportUnmark(PDO $pdo, int $id, string $user): bool {
    $upd = $pdo->prepare("UPDATE Dienste SET ReportedAt = NULL, modified_at = NOW(), modified_by = ? WHERE id = ? AND ReportedAt IS NOT NULL");
    $upd->execute([$user, $id]);
    return $upd->rowCount() > 0;
}
