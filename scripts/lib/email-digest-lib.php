<?php
/**
 * scripts/lib/email-digest-lib.php — when the weekly digest (scripts/email-digest-cron.php) goes
 * out: once a week, at the first hourly run from Sunday 8 PM in the parish (APP_TIMEZONE). The
 * week counts as sent in AppConfig `email_digest_last_sent` (the parish day of that Sunday).
 *
 * Tests: scripts/tests/test-email-digest-schedule.php
 */

require_once __DIR__ . '/../../api/env-loader.php';

const DIGEST_WEEKDAY = 0;   // Sunday
const DIGEST_HOUR = 20;     // 8 PM in the parish

/** Is it the digest's time (Sunday from 8 PM in the parish), whether or not it went out yet? */
function digestTime(?DateTimeInterface $now = null): bool {
    return church_cron_due(DIGEST_WEEKDAY, DIGEST_HOUR, $now);
}

/** Should the digest go out now: its time, and not sent yet this Sunday? */
function digestDue(?string $lastSent, ?DateTimeInterface $now = null): bool {
    return digestTime($now) && $lastSent !== church_today('now', $now);
}

/**
 * Is this the old weekly crontab line (`0 20 * * 0`: Sunday 20:00 UTC, the afternoon in the
 * parish)? The hourly line runs at :05, so it never matches.
 */
function digestOldCrontabRun(?DateTimeInterface $now = null): bool {
    $utc = DateTimeImmutable::createFromInterface($now ?? new DateTimeImmutable('now'))->setTimezone(new DateTimeZone('UTC'));
    return $utc->format('w G') === DIGEST_WEEKDAY . ' ' . DIGEST_HOUR && (int)$utc->format('i') < 5;
}

/** The Sunday the digest last went out, or null. Of several rows with the key the last one counts. */
function digestLastSent(PDO $pdo): ?string {
    $v = $pdo->query("SELECT `Value` FROM AppConfig WHERE `Key`='email_digest_last_sent' ORDER BY id DESC LIMIT 1")->fetchColumn();
    return $v === false || $v === null ? null : (string)$v;
}

/** Record (or take back, with the previous value) the Sunday the digest went out. */
function digestSetLastSent(PDO $pdo, ?string $day): void {
    $id = $pdo->query("SELECT id FROM AppConfig WHERE `Key`='email_digest_last_sent' ORDER BY id DESC LIMIT 1")->fetchColumn();
    if ($id) {
        $pdo->prepare("UPDATE AppConfig SET `Value` = ?, modified_at = NOW(), modified_by = 'email-digest' WHERE id = ?")->execute([(string)$day, $id]);
    } elseif ($day !== null) {
        $pdo->prepare("INSERT INTO AppConfig (`Key`, `Value`, Type, created_at, created_by) VALUES ('email_digest_last_sent', ?, 'string', NOW(), 'email-digest')")->execute([$day]);
    }
}
