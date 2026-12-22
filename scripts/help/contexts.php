<?php
/**
 * scripts/help/contexts.php: which screen is covered by which page of the user manual, as JSON:
 * { "Settings/users": "settings/users.md", "*": "getting-started/find-your-way.md", … }.
 * For scripts/tests/test-help-coverage.mjs, so that the test reads the pages through the same
 * code that serves them (api/help-lib.php).
 *
 * Run: php scripts/help/contexts.php
 */

if (PHP_SAPI !== 'cli') { http_response_code(403); exit("CLI only\n"); }

require_once __DIR__ . '/../../api/help-lib.php';

$contexts = [];
foreach (helpLoadPages()['pages'] as $page) {
    foreach ($page['contexts'] as $key) $contexts[$key] = $page['file'];
}
ksort($contexts);
echo json_encode((object)$contexts, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES), "\n";
