<?php
/**
 * api/login-session-lib.php — Sitzung für einen angemeldeten Benutzer aufbauen (04.10.2026 aus login.php
 * herausgelöst). Gemeinsam für das Passwort-Login (login.php) und „Sign in with Google“ (google-signin.php),
 * damit beide exakt dieselben Rechte, ShareLinks und Tokens setzen.
 * Erwartet: db.php, config-helper.php, permissions.php, tenant-context.php, app-session.php geladen;
 * logError() muss existieren (login.php / google-signin.php definieren sie).
 *
 * @param array $fields  vollständige Benutzer-Zeile (SELECT * FROM Benutzer)
 * @return array Antwort wie login.php: success, user, shareLinks, csrfToken, uploadAuthToken, wsToken
 */
require_once __DIR__ . '/app-session.php';

function appStartUserSession(PDO $pdo, array $fields): array {
    require_once __DIR__ . '/user-restrictions.php';
    $userId = (int)$fields['id'];
    appSessionStart();
    session_regenerate_id(true); // Verhindert Session Fixation Attacks
    
    // User-Daten für Session und Response
    $userData = [
        'id' => $userId,
        'vorname' => $fields['Vorname'] ?? $fields['vorname'] ?? '',
        'nachname' => $fields['Nachname'] ?? $fields['nachname'] ?? '',
        'email' => $fields['Email'] ?? $fields['email'] ?? '',
        'geburtstag' => $fields['Geburtstag'] ?? $fields['geburtstag'] ?? '',
        'address' => $fields['Address'] ?? $fields['Adresse'] ?? '',
        
        // Permissions — zentrale Quelle: api/permissions.php
        'permissions' => buildPermissions($fields),
        // Ausnahmen für Admins (api/user-restrictions.php) — nur für die Anzeige im Browser;
        // durchgesetzt wird serverseitig immer frisch aus der DB
        'restrictions' => normalizeRestrictions($fields['Restrictions'] ?? null),
        'accessRole' => (string)($fields['AccessRole'] ?? ''),
    ];
    // Timesheets-Tab: oberster Admin immer (tsIsPayrollAdmin); sonst nur, wenn freigeschaltet und Stundenzettel-Zahlungsweg
    try {
        require_once __DIR__ . '/timesheets-lib.php';
        $userData['permissions']['Timesheets'] = tsUserSeesTimesheets(getDB(), (int)$userId, tsIsPayrollAdmin((int)$userId, !empty($userData['permissions']['Admin'])));
    } catch (Throwable $e) {
        $userData['permissions']['Timesheets'] = !empty($userData['permissions']['Admin']);
        error_log('[login] timesheets check failed: ' . $e->getMessage());
    }
    
    // Practice-Reiter (05.11.2026): Mitglied oder Chorleiter eines Chors mit Übungsseite
    try {
        require_once __DIR__ . '/practice-lib.php';
        $userData['permissions']['Practice'] = (bool)(ppChoirsForUser(getDB(), (int)$userId) ?: ppStaffChoirsForUser(getDB(), (int)$userId));
    } catch (Throwable $e) { $userData['permissions']['Practice'] = false; }

    // Superuser = Admin ohne Ausnahmen (user-restrictions.php): Menüs nur für den obersten Admin (Concerts, seit 09.10.2026)
    $userData['permissions']['Superuser'] = !empty($userData['permissions']['Admin']) && !hasRestrictions($userData['restrictions']);

    // Passwort-Tresor (15.12.2026): oberster Admin + Personen, für die er den Tresor freigeschaltet hat (VaultMembers)
    $userData['permissions']['Vault'] = $userData['permissions']['Superuser'];
    try {
        $vst = getDB()->prepare("SELECT 1 FROM VaultMembers WHERE UserID = ?");
        $vst->execute([(int)$userId]);
        if ($vst->fetchColumn()) $userData['permissions']['Vault'] = true;
    } catch (Throwable $e) { /* Tabelle fehlt noch */ }

    // In Session speichern
    $_SESSION['user'] = $userData;
    $_SESSION['login_time'] = time();
    $_SESSION['tenant'] = TenantContext::current()->id;  // Phase-0-Stub: immer 'default'
    
    // ============================================================
    // SHARE LINKS LADEN (für dynamische Tabellen-Konfiguration)
    // ============================================================
    
    $shareLinks = [];
    try {
        $shareLinksRaw = $pdo->query("SELECT * FROM ShareLinks")->fetchAll(PDO::FETCH_ASSOC);
        foreach ($shareLinksRaw as $link) {
            $lf = $link['fields'] ?? $link;   // nicht $fields — das sind die Benutzerdaten (HiddenTabs/TodoWatch weiter unten)
            $tabelle = $lf['Tabelle'] ?? $lf['tabelle'] ?? '';
            $shareLink = $lf['ShareLink'] ?? $lf['shareLink'] ?? $lf['Share Link'] ?? '';
            
            if ($tabelle && $shareLink) {
                $shareLinks[$tabelle] = $shareLink;
            }
        }
    } catch (Exception $e) {
        logError("Failed to load ShareLinks: " . $e->getMessage());
    }
    
    $_SESSION['shareLinks'] = $shareLinks;

    // ============================================================
    // TOKENS GENERIEREN
    // ============================================================

    require_once __DIR__ . '/csrf-helper.php';
    $csrfToken = CsrfHelper::ensureToken();

    // Upload Auth Token für Node.js Server
    require_once __DIR__ . '/auth-secret.php';
    $uploadAuthToken = churchFileToken((int)$userId);

    // WebSocket-Auth-Token (api/ws-token.php: valid for an hour, renewed by the heartbeat)
    require_once __DIR__ . '/ws-token.php';
    $wsToken = wsTokenFor((int)$userId);

    // Gmail-Status wie in session.php mitliefern — sonst blendet die Oberfläche nach dem Passwort-Login ✉ aus
    $gmail = ['connected' => false, 'email' => null, 'error' => null];
    try {
        require_once __DIR__ . '/user-gmail.php';
        $gmail = user_gmail_status($pdo, $userId);
    } catch (\Throwable $e) { error_log('[login] gmail status: ' . $e->getMessage()); }

    // Anmelden zählt als „Last seen“ (Passwort und Google; api/presence.php)
    try {
        require_once __DIR__ . '/presence.php';
        presenceSeen($pdo, $userId);
    } catch (Throwable $e) { /* best effort */ }

    $hiddenTabs = array_values(array_filter(array_map('trim', explode(',', (string)($fields['HiddenTabs'] ?? '')))));   // Migration 165

    return [
        'success' => true,
        'user' => $userData + ['gmail' => $gmail, 'hiddenTabs' => $hiddenTabs,
            'todoWatch' => array_values(array_filter(array_map('intval', explode(',', (string)($fields['TodoWatch'] ?? '')))))],   // Migration 166
        'shareLinks' => $shareLinks,
        'csrfToken' => $csrfToken,
        'uploadAuthToken' => $uploadAuthToken,
        'wsToken' => $wsToken
    ];
}
