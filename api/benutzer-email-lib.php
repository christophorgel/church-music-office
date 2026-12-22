<?php
/**
 * api/benutzer-email-lib.php — Eine E-Mail-Adresse gehört zu höchstens EINEM Benutzer.
 *
 * Login und Passwort-Reset suchen den Benutzer per E-Mail (LOWER(TRIM(Email)), LIMIT 1) —
 * teilen sich zwei Konten eine Adresse, ist es Zufall, welches davon angemeldet wird.
 * db-proxy.php prüft deshalb jeden Schreibzugriff auf Benutzer.Email (Anlegen, Ändern, Bulk).
 * Gleich ist, was nach Trim + Kleinschreibung gleich ist; leere Adressen dürfen mehrfach vorkommen.
 *
 *   benutzerEmailKey($email)                → Vergleichsschlüssel ('' = keine Adresse)
 *   benutzerEmailBatchConflict($writes)     → Dublette innerhalb EINER Anfrage (rein, ohne DB)
 *   benutzerEmailConflict($pdo, $writes)    → Fehlermeldung oder null
 *
 * $writes: [['id' => ?int, 'email' => mixed], …] — nur Records, deren Felder Email enthalten;
 * id null = neuer Benutzer.
 */

function benutzerEmailKey($email): string {
    return mb_strtolower(trim((string)$email));
}

/** Zwei Records derselben Anfrage mit derselben Adresse → die Adresse, sonst null. */
function benutzerEmailBatchConflict(array $writes): ?string {
    $seen = [];
    foreach ($writes as $w) {
        $key = benutzerEmailKey($w['email'] ?? '');
        if ($key === '') continue;
        if (isset($seen[$key])) return trim((string)$w['email']);
        $seen[$key] = true;
    }
    return null;
}

function benutzerEmailConflict(PDO $pdo, array $writes): ?string {
    /*
     * Dieselbe id mehrfach in einer Anfrage: die Updates laufen der Reihe nach, stehen bleibt der
     * LETZTE Wert — nur der zählt. Sonst gäbe ein früherer Eintrag die Adresse frei, die der
     * letzte wieder belegt.
     */
    $final = [];
    foreach ($writes as $w) {
        $id = (int)($w['id'] ?? 0);
        if ($id > 0) {
            unset($final["id$id"]);
            $final["id$id"] = $w;
        } else {
            $final[] = $w;
        }
    }
    $writes = array_values($final);

    /*
     * Unveränderte Adresse nicht prüfen: ein Altbestand-Duplikat soll das Speichern anderer
     * Felder (Telefon, Rechte …) nicht blockieren. Solche Records fallen vor BEIDEN Prüfungen
     * heraus — zwei Altbestand-Dubletten in einer Anfrage sind keine neue Dublette.
     */
    $current = $pdo->prepare('SELECT Email FROM Benutzer WHERE id = ?');
    $changed = [];
    foreach ($writes as $w) {
        $id = (int)($w['id'] ?? 0);
        if ($id > 0) {
            $current->execute([$id]);
            if (benutzerEmailKey($current->fetchColumn()) === benutzerEmailKey($w['email'] ?? '')) continue;
        }
        $changed[] = $w;
    }

    $dup = benutzerEmailBatchConflict($changed);
    if ($dup !== null) return "The email address $dup is used more than once in this request.";

    /*
     * Records, die ihre Adresse ÄNDERN, geben die alte frei (sonst scheiterte ein Tausch zweier
     * Adressen im Bulk-Update an sich selbst). Ein unveränderter Record behält seine Adresse und
     * bleibt deshalb in der Suche sichtbar.
     */
    $ownIds = array_values(array_filter(array_map(fn($w) => (int)($w['id'] ?? 0), $changed)));

    foreach ($changed as $w) {
        $key = benutzerEmailKey($w['email'] ?? '');
        if ($key === '') continue;

        $sql = 'SELECT id, Vorname, Nachname, Aktiv FROM Benutzer WHERE LOWER(TRIM(Email)) = ?';
        $params = [$key];
        if ($ownIds) {
            $sql .= ' AND id NOT IN (' . implode(',', array_fill(0, count($ownIds), '?')) . ')';
            $params = array_merge($params, $ownIds);
        }
        $st = $pdo->prepare($sql . ' LIMIT 1');
        $st->execute($params);
        $other = $st->fetch(PDO::FETCH_ASSOC);
        if ($other) {
            $name = trim(($other['Vorname'] ?? '') . ' ' . ($other['Nachname'] ?? '')) ?: 'user ' . $other['id'];
            $inactive = isset($other['Aktiv']) && (int)$other['Aktiv'] === 0 ? ', inactive' : '';
            return 'The email address ' . trim((string)$w['email']) . " is already used by another account ($name$inactive).";
        }
    }
    return null;
}
