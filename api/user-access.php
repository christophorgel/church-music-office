<?php
/**
 * api/user-access.php — Access im Benutzerprofil (08.11.2026): Ergebnis der automatischen Menü-Regeln
 * für eine Person, jeweils mit Grund. Nur Admins.
 *
 *  GET ?id=<BenutzerID> → { rules: { '*'|Admin|Superuser|Timesheets|Practice: {on, why} },
 *                            hidden: [tabKey…], forced: [tabKey…] }
 *
 * Die Schlüssel entsprechen den `permission`-Werten der Menüpunkte in src/core/tabs.js ohne eigene
 * Rechte-Spalte. „Never" = Benutzer.HiddenTabs, „Always" = Benutzer.ForcedTabs (derzeit nur Timesheets wirksam).
 */
require_once __DIR__ . '/endpoint-bootstrap.php';
apiGuard();
require_once __DIR__ . '/app-session.php';
appSessionStart();

function uaOut($data, int $code = 200): void {
    http_response_code($code);
    header('Content-Type: application/json; charset=UTF-8');
    echo json_encode($data, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    exit;
}
if (!isset($_SESSION['user'])) uaOut(['error' => 'AUTH_REQUIRED'], 401);
if (empty($_SESSION['user']['permissions']['Admin']) || !empty($_SESSION['scope'])) uaOut(['error' => 'Admin required'], 403);

require_once __DIR__ . '/db.php';
require_once __DIR__ . '/user-restrictions.php';
require_once __DIR__ . '/timesheets-lib.php';
require_once __DIR__ . '/practice-lib.php';
$pdo = getDB();

$id = (int)($_GET['id'] ?? 0);
$st = $pdo->prepare("SELECT id, Admin, HiddenTabs, ForcedTabs FROM Benutzer WHERE id = ?");
$st->execute([$id]);
$u = $st->fetch(PDO::FETCH_ASSOC) ?: uaOut(['error' => 'User not found'], 404);
$list = fn($v) => array_values(array_filter(array_map('trim', explode(',', (string)$v))));

$isAdmin = (int)$u['Admin'] === 1;
$limited = $isAdmin && hasRestrictions(userRestrictions($id));
[$tsOn, $tsWhy] = tsTimesheetsAuto($pdo, $id, tsIsPayrollAdmin($id, $isAdmin));
$names = fn(array $rows) => implode(', ', array_column($rows, 'Name'));
$member = ppChoirsForUser($pdo, $id);
$staff = ppStaffChoirsForUser($pdo, $id);

uaOut([
    'rules' => [
        '*'         => ['on' => true, 'why' => 'everyone'],
        'Admin'     => ['on' => $isAdmin, 'why' => $isAdmin ? 'admin' : 'admins only'],
        'Superuser' => ['on' => $isAdmin && !$limited, 'why' => $isAdmin && !$limited ? 'admin without limits' : 'music director only'],
        'Timesheets'=> ['on' => $tsOn, 'why' => $tsWhy],
        'Practice'  => ['on' => (bool)($member || $staff),
                        'why' => $member || $staff ? 'in ' . $names(array_merge($member, $staff)) : 'not in a choir with a practice page'],
    ],
    'hidden' => $list($u['HiddenTabs']),
    'forced' => $list($u['ForcedTabs'] ?? ''),
]);
