<?php
/**
 * /api/version.php - Gibt aktuelle APP_VERSION zurück
 *
 * Wird vom Client geprüft:
 * - Nach Login (bevor App startet)
 * - Bei Tab-Fokus (visibilitychange)
 *
 * Wenn sich die Version geändert hat → Client macht location.reload()
 * damit neue JS/CSS-Dateien und Import Map geladen werden.
 */

header('Content-Type: application/json; charset=UTF-8');
header('Cache-Control: no-cache, no-store, must-revalidate');

require_once __DIR__ . '/../version.php';

echo json_encode([
  'version' => APP_VERSION
]);
