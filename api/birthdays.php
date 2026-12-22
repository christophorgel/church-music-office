<?php
/**
 * api/birthdays.php — Geburtstage für Services (I-10, 18.10.2026).
 *
 * GET ?from=YYYY-MM-DD&to=YYYY-MM-DD → {birthdays: [{day, id, name, choirs}]}
 * Nur die Mitglieder der Chöre, die der Benutzer leitet (ChoirStaff) — dieselbe Regel wie im
 * Kalender-Feed (api/birthdays-lib.php). Wer keinen Chor leitet, bekommt eine leere Liste.
 */
require_once __DIR__ . '/endpoint-bootstrap.php';
require_once __DIR__ . '/birthdays-lib.php';

['user' => $user, 'pdo' => $pdo] = apiBootstrap(['methods' => ['GET'], 'csrf' => 'none', 'closeSession' => true]);

apiRun(function () use ($pdo, $user) {
    $iso = fn($v) => preg_match('/^\d{4}-\d{2}-\d{2}$/', (string)$v) ? (string)$v : null;
    $from = $iso($_GET['from'] ?? '') ?? church_today('-31 days');
    $to = $iso($_GET['to'] ?? '') ?? church_today('+365 days');
    if ($to < $from) [$from, $to] = [$to, $from];

    $st = $pdo->prepare("SELECT ChoirID FROM ChoirStaff WHERE BenutzerID = ?");
    $st->execute([(int)($user['id'] ?? 0)]);
    $people = churchChoirBirthdays($pdo, $st->fetchAll(PDO::FETCH_COLUMN));

    echo json_encode(['birthdays' => birthdaysBetween($people, $from, $to)], JSON_UNESCAPED_UNICODE);
});
