<?php
/**
 * api/rehearsal-service-music-lib.php — Service-Musik einer Chorprobe (04.10.2026, Migration 163).
 * Eine Probe zeigt eine Mappe (ServiceScores) eines Dienstes: im Proben-Fenster, in „Download All“
 * und in der iPad-App. Ohne eigene Wahl (Dienste.ServiceMusicDienstID leer) automatisch die Choir-Mappe
 * des nächsten Sonntags, an dem einer der Chöre der Probe singt.
 */
const RSM_REHEARSAL_TYPES = [5, 6];
const RSM_ROLES = ['choir' => 'Choir folder', 'organist' => 'Organist folder', 'cantor' => 'Cantor folder',
    'oneanddone' => 'One & Done folder', 'all' => 'Full folder'];

function rsmServiceLabel(array $d): string {
    return church_format_day((string)$d['Datum'], 'D M j') . ($d['Uhrzeit'] ? ', ' . substr((string)$d['Uhrzeit'], 0, 5) : '');
}

/** Nächster Sonntag nach der Probe, an dem einer ihrer Chöre in einer Messe singt (oder null) */
function rsmAutoTarget(PDO $pdo, array $rehearsal): ?array {
    $st = $pdo->prepare("SELECT ChoirID FROM ServiceChoirs WHERE DiensteID = ?");
    $st->execute([(int)$rehearsal['id']]);
    $choirs = array_map('intval', $st->fetchAll(PDO::FETCH_COLUMN));
    if (!$choirs) return null;
    $ph = implode(',', array_fill(0, count($choirs), '?'));
    $st = $pdo->prepare("SELECT d.id, d.Datum, d.Uhrzeit, d.Feast FROM Dienste d
        WHERE d.Auswahl = 1 AND DAYOFWEEK(d.Datum) = 1 AND d.Datum > ? AND d.Datum <= DATE_ADD(?, INTERVAL 21 DAY)
          AND EXISTS (SELECT 1 FROM ServiceChoirs sc WHERE sc.DiensteID = d.id AND sc.ChoirID IN ($ph))
        ORDER BY d.Datum, d.Uhrzeit LIMIT 1");
    $st->execute([$rehearsal['Datum'], $rehearsal['Datum'], ...$choirs]);
    return $st->fetch(PDO::FETCH_ASSOC) ?: null;
}

/**
 * Wirksame Service-Musik einer Probe: ['auto'=>bool, 'dienstId', 'role', 'label', 'scoreId'|null] oder null.
 * $rehearsal braucht id, Datum, ServiceMusicDienstID, ServiceMusicRole.
 */
function rsmEffective(PDO $pdo, array $rehearsal): ?array {
    $role = (string)($rehearsal['ServiceMusicRole'] ?? '');
    if ($role === 'none') return null;
    $chosen = (int)($rehearsal['ServiceMusicDienstID'] ?? 0);
    if ($chosen > 0) {
        $st = $pdo->prepare("SELECT id, Datum, Uhrzeit, Feast FROM Dienste WHERE id = ?");
        $st->execute([$chosen]);
        $target = $st->fetch(PDO::FETCH_ASSOC) ?: null;
        $auto = false;
    } else {
        $target = rsmAutoTarget($pdo, $rehearsal);
        $auto = true;
    }
    if (!$target) return null;
    $role = isset(RSM_ROLES[$role]) ? $role : 'choir';
    $st = $pdo->prepare("SELECT id FROM ServiceScores WHERE DiensteID = ? AND Role = ? ORDER BY id DESC LIMIT 1");
    $st->execute([(int)$target['id'], $role]);
    $scoreId = (int)$st->fetchColumn() ?: null;
    return ['auto' => $auto, 'dienstId' => (int)$target['id'], 'role' => $role, 'scoreId' => $scoreId,
        'label' => RSM_ROLES[$role] . ' · ' . rsmServiceLabel($target)];
}

/**
 * Darf ein Chormitglied diese ServiceScores-Zeile laden, weil sie Service-Musik einer kommenden Probe
 * eines seiner Chöre ist? (iPad-Download auch bei von Hand gewähltem Dienst)
 */
function rsmScoreLinkedToMyRehearsal(PDO $pdo, array $choirIds, array $score, string $today): bool {
    if (!$choirIds) return false;
    $ph = implode(',', array_fill(0, count($choirIds), '?'));
    $st = $pdo->prepare("SELECT DISTINCT d.id, d.Datum, d.ServiceMusicDienstID, d.ServiceMusicRole FROM Dienste d
        JOIN ServiceChoirs sc ON sc.DiensteID = d.id AND sc.ChoirID IN ($ph)
        WHERE d.Auswahl IN (5, 6) AND d.Datum >= ?");
    $st->execute([...$choirIds, $today]);
    foreach ($st->fetchAll(PDO::FETCH_ASSOC) as $r) {
        $e = rsmEffective($pdo, $r);
        if ($e && $e['dienstId'] === (int)$score['DiensteID'] && $e['role'] === (string)$score['Role']) return true;
    }
    return false;
}
