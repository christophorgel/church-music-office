<?php
/**
 * scripts/deactivate-expired-users-cron.php — Automatisches Ausscheiden von Benutzern (CLI only).
 *
 * Setzt Benutzer, deren letzter aktiver Tag (`AktivBis`) abgelaufen ist, auf inaktiv und
 * entfernt sie aus allen Chorgruppen (ChoirMembers.Active=0, ActiveUntil=AktivBis — damit die
 * Payroll außerhalb der Saison weiß, bis wann die Mitgliedschaft zählte). So bleiben ausscheidende
 * Section Leaders bis einschließlich ihres Stichtags voll aktiv (in den Chören, bekommen
 * Gruppen-Emails) und werden erst am Folgetag automatisch deaktiviert.
 *
 * Auswahl: Aktiv=1 AND AktivBis IS NOT NULL AND AktivBis < heute (Kalendertag der Pfarrei, church_today())
 *   → am Stichtag selbst noch aktiv; ab dem Tag DANACH inaktiv.
 *
 * Soft-Delete: Benutzer- und ChoirMembers-Records bleiben erhalten (Dienste/Payroll-Historie
 * unangetastet). `Section Leader`-Flag bleibt gesetzt, damit die Payroll-Historie sichtbar
 * bleibt; das Payroll-Gate (Payments.leaderActiveOn) stoppt neue Fees ab AktivBis.
 *
 * Cron: täglich, nach Mitternacht in der Pfarrei (20 9 * * * Serverzeit UTC, siehe scripts/README.md)
 *       — /opt/plesk/php/8.3/bin/php scripts/deactivate-expired-users-cron.php
 */

if (php_sapi_name() !== 'cli') { http_response_code(403); exit("CLI only\n"); }

require_once __DIR__ . '/../api/env-loader.php';   // church_today(), church_log_stamp()
require_once __DIR__ . '/../api/db.php';

$log = fn(string $m) => print('[' . church_log_stamp() . '] ' . $m . "\n");   // parish wall clock, with its offset

try {
    $pdo = getDB();
} catch (Throwable $e) {
    $log('FEHLER: DB-Verbindung fehlgeschlagen — ' . $e->getMessage());
    exit(1);
}

$dueStmt = $pdo->prepare(
    "SELECT id, Vorname, Nachname, AktivBis
     FROM Benutzer
     WHERE Aktiv = 1 AND AktivBis IS NOT NULL AND AktivBis < ?"
);
$dueStmt->execute([church_today()]);   // parish calendar day, the server clock is UTC
$due = $dueStmt->fetchAll(PDO::FETCH_ASSOC);

if (!$due) {
    $log('Keine ausgelaufenen Benutzer — nichts zu tun.');
    exit(0);
}

// ActiveUntil kommt mit Migration 098. Läuft der Cron vor der Migration, trotzdem deaktivieren
// (nur ohne Enddatum) statt jeden Benutzer mit „Unknown column" zurückzurollen.
$hasActiveUntil = (bool)$pdo->query("SELECT COUNT(*) FROM information_schema.COLUMNS
                                      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'ChoirMembers' AND COLUMN_NAME = 'ActiveUntil'")->fetchColumn();
if (!$hasActiveUntil) $log('WARNUNG: ChoirMembers.ActiveUntil fehlt (Migration 098 nicht angewandt) — Enddatum der Mitgliedschaften wird nicht gespeichert.');

$deactivate    = $pdo->prepare("UPDATE Benutzer SET Aktiv = 0, modified_at = NOW(), modified_by = 'cron:auto-retire' WHERE id = ?");
$leaveChoirs   = $pdo->prepare("UPDATE ChoirMembers SET Active = 0" . ($hasActiveUntil ? ", ActiveUntil = :until" : "")
                             . ", modified_at = NOW(), modified_by = 'cron:auto-retire' WHERE BenutzerID = :uid AND (Active = 1 OR Active IS NULL OR Active = '1')");

$total = 0;
foreach ($due as $u) {
    $name = trim(($u['Vorname'] ?? '') . ' ' . ($u['Nachname'] ?? '')) ?: ('#' . $u['id']);
    $pdo->beginTransaction();
    try {
        $deactivate->execute([$u['id']]);
        $leaveChoirs->execute($hasActiveUntil ? ['until' => $u['AktivBis'], 'uid' => $u['id']] : ['uid' => $u['id']]);
        $removed = $leaveChoirs->rowCount();
        $pdo->commit();
        $total++;
        $log("Deaktiviert: $name (AktivBis {$u['AktivBis']}) — aus $removed Chorgruppe(n) entfernt.");
    } catch (Throwable $e) {
        $pdo->rollBack();
        $log("FEHLER bei $name (#{$u['id']}): " . $e->getMessage());
    }
}

$log("Fertig — $total Benutzer automatisch ausgeschieden.");
exit(0);
