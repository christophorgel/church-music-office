<?php
/**
 * scripts/tests/test-help-content.php
 * Checks the user manual itself (help/content/): every page has valid front matter, a title, a
 * summary and an audience, an overview short enough for the in-app help, links and images that
 * exist, no slug or screen claimed twice, and it renders. The rules live in
 * helpContentProblems() (api/help-lib.php), the same code that renders the manual. No database.
 *
 * Run: php scripts/tests/test-help-content.php
 */

require_once __DIR__ . '/../../api/help-lib.php';

$problems = helpContentProblems();
$pages = helpLoadPages()['pages'];

foreach ($problems as $p) echo "  FAIL - $p\n";
if (!$problems) echo '  ok - ' . count($pages) . " pages, no problems\n";

echo "\n" . ($problems ? 0 : 1) . ' passed, ' . count($problems) . " failed\n";
exit($problems ? 1 : 0);
