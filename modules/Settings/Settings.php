<?php
/**
 * /modules/Settings/Settings.php
 * Settings — Konfiguration der App.
 *
 * Navigation: obere Zeile = Übersicht + Gruppen (.subnav/.subtab aus module-layout.css),
 * zweite Zeile = Seiten der aktiven Gruppe. Settings.js blendet die passende Seitenzeile
 * und das Panel ein (hidden-Attribut), Deep-Link #/Settings/<key>.
 * Die Beschriftungen hier und der Seitenkatalog in settings-pages.js (SETTINGS_GROUPS)
 * müssen gleich bleiben.
 */
require_once __DIR__ . '/../../api/app-session.php';
appSessionStart();
if (!isset($_SESSION['user'])) {
    http_response_code(401);
    die('Not authenticated');
}
$perms = $_SESSION['user']['permissions'] ?? [];
if (empty($perms['Admin']) && empty($perms['Settings'])) {
    http_response_code(403);
    die('Not allowed');
}

$groups = [
    'organization' => ['label' => 'Organization', 'pages' => [
        'general'    => 'General',
        'users'      => 'Users',
        'emails'     => 'Email Templates',
        'mail'       => 'Email Sending',
        'automation' => 'Automations',
        'timesheets' => 'Payroll & Timesheets',
        'accounts'   => 'Chart of Accounts',
    ]],
    'services' => ['label' => 'Services', 'pages' => [
        'servicetypes'     => 'Service Types',
        'servicetemplates' => 'Recurring Services',
        'verse'            => 'Liturgical Calendar',
    ]],
    'library' => ['label' => 'Library', 'pages' => [
        'archivetypes' => 'Archive Types',
        'hymnals'      => 'Hymnals',
    ]],
    'advanced' => ['label' => 'Advanced', 'pages' => [
        'modalbuilder' => 'Modal Builder',
    ]],
];
$h = fn($s) => htmlspecialchars($s, ENT_QUOTES, 'UTF-8');
?>
<div id="settings-module" class="module-container">
    <nav class="settings-nav" aria-label="Settings sections">
        <div class="subnav settings-groupnav">
            <button type="button" class="subtab settings-group" data-group="home">Overview</button>
<?php foreach ($groups as $gKey => $g): ?>
            <button type="button" class="subtab settings-group" data-group="<?= $h($gKey) ?>"><?= $h($g['label']) ?></button>
<?php endforeach; ?>
        </div>
<?php foreach ($groups as $gKey => $g): ?>
        <div class="subnav settings-pagenav" data-group="<?= $h($gKey) ?>" aria-label="<?= $h($g['label']) ?> pages" hidden>
<?php foreach ($g['pages'] as $pKey => $pLabel): ?>
            <button type="button" class="subtab settings-tab" data-tab="<?= $h($pKey) ?>"><?= $h($pLabel) ?></button>
<?php endforeach; ?>
        </div>
<?php endforeach; ?>
    </nav>

    <div class="settings-content">
        <div id="settings-panel-home" class="settings-panel" data-group="home" hidden></div>
<?php foreach ($groups as $gKey => $g): ?>
<?php foreach ($g['pages'] as $pKey => $pLabel): ?>
        <div id="settings-panel-<?= $h($pKey) ?>" class="settings-panel" data-group="<?= $h($gKey) ?>" hidden></div>
<?php endforeach; ?>
<?php endforeach; ?>
    </div>
</div>

<!-- Gemeinsames Modal aller Settings-Seiten (showModal in Settings.js) -->
<div id="settingsModal" class="settings-modal" role="dialog" aria-modal="true" aria-labelledby="modalTitle">
    <div class="modal-container">
        <div class="modal-header">
            <h2 id="modalTitle">Edit</h2>
            <button type="button" class="modal-close" aria-label="Close">&times;</button>
        </div>
        <div class="modal-body" id="modalBody"></div>
        <div class="modal-footer">
            <button type="button" class="btn btn-secondary" id="modalCancel">Cancel</button>
            <button type="button" class="btn btn-primary" id="modalSave">Save</button>
        </div>
    </div>
</div>
