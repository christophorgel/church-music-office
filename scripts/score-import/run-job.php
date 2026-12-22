<?php
// CLI: php scripts/score-import/run-job.php <jobId> [build]  — Pipeline eines Auftrags ohne Browser ausführen (Tests).
if (PHP_SAPI !== 'cli') exit(1);
require __DIR__ . '/../../api/env-loader.php';
require __DIR__ . '/../../api/score-import-lib.php';
$id = $argv[1] ?? '';
if (($argv[2] ?? '') === 'build') { print_r(siBuild($id)); exit; }
siRunPipeline($id, 1);
echo json_encode(siMeta(siJobDir($id)), JSON_PRETTY_PRINT | JSON_UNESCAPED_UNICODE), "\n";
