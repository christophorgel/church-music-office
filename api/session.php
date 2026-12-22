<?php
/**
 * api/session.php - Session Check Endpoint
 */
require_once __DIR__ . '/security-headers.php';
/**
 *
 * Prüft ob gültige PHP Session existiert
 * Gibt User-Daten zurück wenn eingeloggt
 *
 * Gibt auch Settings zurück (aus AppConfig):
 * - version
 * - versionDate
 */
header('Content-Type: application/json; charset=UTF-8');

require_once __DIR__ . '/cors-helper.php';
if (!applyCors('GET, POST, OPTIONS', 'Content-Type')) {
    http_response_code(403);
    die(json_encode(['error' => 'Origin not allowed']));
}
handlePreflight();

require_once __DIR__ . '/app-session.php';
appSessionStart();

// ============================================================
// APP CONFIG LADEN
// ============================================================

$version = '2.0';
$versionDate = '';
require_once __DIR__ . '/env-loader.php';
$churchName = church_identity()['name'];
if (true) {
    require_once __DIR__ . '/config-helper.php';

    try {
        $appConfig = AppConfig::instance();
        $version = $appConfig->get('app_version', '2.0');
        $versionDate = $appConfig->get('app_version_date', '');
        $churchName = $appConfig->get('church_name', $churchName);

    } catch (Exception $e) {
        // Fehler ignorieren, Defaults verwenden
    }
}

// ============================================================
// CSRF TOKEN
// ============================================================

require_once __DIR__ . '/csrf-helper.php';
$csrfToken = CsrfHelper::ensureToken();

// ============================================================
// UPLOAD AUTH TOKEN (für Node.js Server)
// ============================================================

$uploadAuthToken = null;
if (isset($_SESSION['user'])) {
    // Auth Token nur für eingeloggte User generieren
    require_once __DIR__ . '/auth-secret.php';
    $uploadAuthToken = churchFileToken((int)($_SESSION['user']['id'] ?? 0));
}

// ============================================================
// SESSION PRÜFEN
// ============================================================

/*
 * Migrations not run yet (migration-status.php): an admin stays signed in and gets the list, so
 * the client can say they have to run. Everyone else is treated as signed out until they have.
 * The session itself is kept, so nobody has to sign in again afterwards.
 */
$pendingMigrations = [];
$migrationsUntracked = false;
$updating = false;
if (isset($_SESSION['user'])) {
    try {
        require_once __DIR__ . '/db.php';
        require_once __DIR__ . '/migration-status.php';
        ['pending' => $pendingMigrations, 'untracked' => $migrationsUntracked] = migrationStatus(getDB());
        $updating = migrationGate($pendingMigrations, !empty($_SESSION['user']['permissions']['Admin'])) === 'blocked';
    } catch (Throwable $e) {
        error_log('[session] migration status: ' . $e->getMessage());
    }
}

if ($updating) {
    echo json_encode([
        'loggedIn' => false,
        'updating' => true,
        'message' => MIGRATIONS_PENDING_MESSAGE,
        'csrfToken' => $csrfToken,
        'version' => $version,
        'versionDate' => $versionDate,
        'churchName' => $churchName
    ]);
} elseif (isset($_SESSION['user'])) {
    // App start counts as "last seen". The mobile app sends no heartbeat, this is its only mark.
    try {
        require_once __DIR__ . '/db.php';
        require_once __DIR__ . '/presence.php';
        presenceSeen(getDB(), (int)($_SESSION['user']['id'] ?? 0));
    } catch (Throwable $e) { /* best effort */ }

    // WebSocket-Token für eingeloggten User (api/ws-token.php: valid for an hour, renewed by the heartbeat)
    require_once __DIR__ . '/ws-token.php';
    $wsToken = wsTokenFor((int)($_SESSION['user']['id'] ?? 0));

    // Eigenes Google-Konto zum Senden (user-gmail.php): ohne Verbindung blendet die Oberfläche ✉ aus
    $gmail = ['connected' => false, 'email' => null, 'error' => null];
    try {
        require_once __DIR__ . '/db.php';
        require_once __DIR__ . '/user-gmail.php';
        $gmail = user_gmail_status(getDB(), (int)($_SESSION['user']['id'] ?? 0));
    } catch (\Throwable $e) { error_log('[session] gmail status: ' . $e->getMessage()); }

    // Timesheets-Reiter frisch (08.11.2026): Zahlungsweg oder „Always" im Benutzerprofil wirken ohne Neu-Login
    try {
        require_once __DIR__ . '/db.php';
        require_once __DIR__ . '/timesheets-lib.php';
        $tuid = (int)($_SESSION['user']['id'] ?? 0);
        if ($tuid > 0 && empty($_SESSION['scope'])) {
            $_SESSION['user']['permissions']['Timesheets'] = tsUserSeesTimesheets(getDB(), $tuid, tsIsPayrollAdmin($tuid, !empty($_SESSION['user']['permissions']['Admin'])));
        }
    } catch (\Throwable $e) { /* best effort */ }

    // Practice-Reiter (05.11.2026) frisch, ohne Neu-Login: Mitglied oder Chorleiter eines Chors mit Übungsseite
    try {
        require_once __DIR__ . '/db.php';
        require_once __DIR__ . '/practice-lib.php';
        $puid = (int)($_SESSION['user']['id'] ?? 0);
        $_SESSION['user']['permissions']['Practice'] = (bool)(ppChoirsForUser(getDB(), $puid) ?: ppStaffChoirsForUser(getDB(), $puid));
    } catch (\Throwable $e) { /* best effort */ }

    // Passwort-Tresor (15.12.2026) frisch, ohne Neu-Login: oberster Admin + freigeschaltete Personen (VaultMembers)
    try {
        require_once __DIR__ . '/db.php';
        $vuid = (int)($_SESSION['user']['id'] ?? 0);
        $vst = getDB()->prepare("SELECT 1 FROM VaultMembers WHERE UserID = ?");
        $vst->execute([$vuid]);
        $_SESSION['user']['permissions']['Vault'] = empty($_SESSION['scope']) && (!empty($_SESSION['user']['permissions']['Superuser']) || (bool)$vst->fetchColumn());
    } catch (\Throwable $e) { /* best effort */ }

    // Ausgeblendete Menüpunkte (Benutzer.HiddenTabs, Migration 165) — frisch, ohne Neu-Login
    $hiddenTabs = [];
    try {
        require_once __DIR__ . '/db.php';
        $st = getDB()->prepare("SELECT HiddenTabs FROM Benutzer WHERE id = ?");
        $st->execute([(int)($_SESSION['user']['id'] ?? 0)]);
        $hiddenTabs = array_values(array_filter(array_map('trim', explode(',', (string)$st->fetchColumn()))));
    } catch (\Throwable $e) { /* Spalte fehlt noch */ }
    // To-Do mitlesen (Benutzer.TodoWatch, Migration 166)
    $todoWatch = [];
    try {
        $st = getDB()->prepare("SELECT TodoWatch FROM Benutzer WHERE id = ?");
        $st->execute([(int)($_SESSION['user']['id'] ?? 0)]);
        $todoWatch = array_values(array_filter(array_map('intval', explode(',', (string)$st->fetchColumn()))));
    } catch (\Throwable $e) { /* Spalte fehlt noch */ }

    echo json_encode([
        'loggedIn' => true,
        'user' => $_SESSION['user'] + ['gmail' => $gmail, 'hiddenTabs' => $hiddenTabs, 'todoWatch' => $todoWatch],
        'shareLinks' => $_SESSION['shareLinks'] ?? [],
        'csrfToken' => $csrfToken,
        'uploadAuthToken' => $uploadAuthToken,
        'wsToken' => $wsToken,
        'pendingMigrations' => $pendingMigrations,
        'migrationsUntracked' => $migrationsUntracked,
        'version' => $version,
        'versionDate' => $versionDate,
        'churchName' => $churchName
    ]);
} else {
    echo json_encode([
        'loggedIn' => false,
        'csrfToken' => $csrfToken,
        'googleSignIn' => (function () { require_once __DIR__ . '/user-gmail.php'; return gsignin_configured(); })(),
        'version' => $version,
        'versionDate' => $versionDate,
        'churchName' => $churchName
    ]);
}
