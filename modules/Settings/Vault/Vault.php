<?php
/**
 * /modules/Settings/Vault/Vault.php — Passwort-Tresor (15.12.2026). Oberster Admin und freigeschaltete Personen.
 * Daten: api/vault.php (nur Chiffrate). Verschlüsselung: vault-crypto.js. Oberfläche: Vault.js.
 */
require_once __DIR__ . '/../../../api/app-session.php';
appSessionStart();
if (!isset($_SESSION['user'])) { http_response_code(401); die('Not authenticated'); }
if (empty($_SESSION['user']['permissions']['Vault'])) { http_response_code(403); die('Not allowed'); }
?>
<div id="vault-module" class="module-container">
    <div class="toolbar-card" id="vToolbar" hidden>
        <div class="toolbar-row">
            <div class="toolbar-group">
                <input type="search" class="field-input" id="vSearch" placeholder="Search passwords…" autocomplete="off">
            </div>
            <div class="toolbar-group">
                <span class="v-timer" id="vTimer"></span>
                <button type="button" class="btn btn-secondary" id="vAccess" hidden>👥 Access</button>
                <button type="button" class="btn btn-secondary" id="vSecurity">🛡 Security</button>
                <button type="button" class="btn btn-secondary" id="vLock">🔒 Lock</button>
                <button type="button" class="btn btn-primary" id="vAdd">+ New password</button>
            </div>
        </div>
    </div>
    <div id="vMain"><div class="v-empty">Loading…</div></div>
</div>
