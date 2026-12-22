<?php
/**
 * api/permissions.php — EINZIGE Quelle der Wahrheit für Benutzer-Berechtigungen.
 *
 * Früher doppelt (und divergent) in login.php (Web) + app-auth-helper.php (iPad).
 * Neues Modul/Recht: NUR hier eine Zeile ergänzen (+ DB-Spalte + SettingsUsers.js).
 *
 * Jede Permission = eine TINYINT(1)-Spalte in der Benutzer-Tabelle.
 * Rollen (Kantor/SectionLeader/Chor) sind KEINE Permissions und bleiben separat.
 */

const PERMISSION_FIELDS = [
    'Budget', 'Services', 'Choir', 'Archive',
    'Absences Choir', 'Todo', 'Schoolservice', 'Staff',
    'Settings', 'Admin', 'Dashboard', 'Privat', 'Warmups',
    'Complete', 'MusicEditor', 'Organist', 'OrgChart',
];

/** Wandelt einen Benutzer-DB-Row in die Permissions-Map (bool je Feld). */
function buildPermissions(array $row): array {
    $out = [];
    foreach (PERMISSION_FIELDS as $f) {
        $v = $row[$f] ?? false;
        $out[$f] = ($v === true || $v === 'true' || $v === 1 || $v === '1');
    }
    return $out;
}
