<?php
/**
 * api/mail-send-policy.php — Wer darf über mail-send.php an wen schreiben, und welche
 * /uploads/-Dateien dürfen als Anhang raus. Reine Funktionen (keine DB, kein .env),
 * damit CLI-testbar: scripts/tests/test-mail-send-policy.php.
 */

/**
 * Permissions, die an beliebige Adressen schreiben dürfen. Services = Dienstplanung
 * (u. a. Bestatter-/Büro-Kontakte außerhalb der Benutzer-Tabelle).
 */
const MAIL_SEND_ANY_RECIPIENT_PERMISSIONS = ['Admin', 'Services'];

/** /uploads/<ordner>/…, die als Mail-Anhang erlaubt sind (dazu numerische <worksId>-Ordner). */
const MAIL_SEND_UPLOAD_DIRS = ['temp-pdfs', 'service-scores', 'occasion-files'];

function mailSendCanMailAnyone(array $permissions): bool {
    foreach (MAIL_SEND_ANY_RECIPIENT_PERMISSIONS as $p) {
        if (!empty($permissions[$p])) return true;
    }
    return false;
}

/**
 * Empfänger, die dieser User NICHT anschreiben darf. Ohne Services/Admin nur interne
 * Adressen: aktive Benutzer + admin_email (Absence-Anträge, Chor- und Verfügbarkeits-Mails).
 *
 * @param string[] $recipients  bereits validierte Adressen
 * @param string[] $internal    interne Adressen (Groß-/Kleinschreibung egal)
 * @return string[]
 */
function mailSendDisallowedRecipients(array $recipients, array $permissions, array $internal): array {
    if (mailSendCanMailAnyone($permissions)) return [];
    $known = [];
    foreach ($internal as $e) {
        $e = strtolower(trim((string)$e));
        if ($e !== '') $known[$e] = true;
    }
    return array_values(array_filter($recipients, fn($r) => !isset($known[strtolower(trim((string)$r))])));
}

/** Schlichte Adresse: gültig und nur druckbares ASCII ohne Anführungszeichen (kein Quoting im Header). */
function mailSendIsPlainAddress(string $e): bool {
    return filter_var($e, FILTER_VALIDATE_EMAIL) !== false && !preg_match('/[^\x21-\x7E]|"/', $e);
}

/**
 * To/Cc/Bcc aus dem mail-send-Payload (kantorEmails bzw. kantorEmail, ccEmails, bccEmails):
 * nur gültige, schlichte Adressen (druckbares ASCII, keine Anführungszeichen), jede nur einmal
 * über alle drei Felder (Groß-/Kleinschreibung egal, To vor Cc vor Bcc). Leer gelassenes To mit
 * Cc/Bcc → der Absender selbst steht im To, damit eine reine Bcc-Rundmail (Gruppe, ohne dass
 * alle Adressen sichtbar sind) verschickt werden kann. War im To etwas eingetragen, aber nichts
 * davon gültig, bleibt To leer (→ 400) statt still an den Absender zu gehen.
 * 'invalid': ungültige Einträge aus Cc/Bcc (→ 400 in mail-send.php, nichts still weglassen).
 * Ungültiges im To fällt wie bisher still heraus — bestehende Aufrufer verlassen sich darauf.
 *
 * @return array{to:string[],cc:string[],bcc:string[],invalid:string[]}
 */
function mailSendRecipientLists(array $input, string $senderEmail = ''): array {
    $seen = [];
    $invalid = [];
    $pick = function ($list, bool $strict = false) use (&$seen, &$invalid): array {
        if (is_string($list)) $list = preg_split('/[,;]+/', $list) ?: [];
        if (!is_array($list)) return [];
        $out = [];
        foreach ($list as $e) {
            if (!is_string($e)) continue;
            $e = trim($e);
            $key = strtolower($e);
            if (!mailSendIsPlainAddress($e)) {
                if ($strict && $e !== '') $invalid[] = $e;
                continue;
            }
            if (isset($seen[$key])) continue;
            $seen[$key] = true;
            $out[] = $e;
        }
        return $out;
    };

    $toRaw = $input['kantorEmails'] ?? [];
    if (!is_array($toRaw) || !$toRaw) $toRaw = (string)($input['kantorEmail'] ?? '');
    $toGiven = trim(is_array($toRaw) ? implode('', array_filter($toRaw, 'is_string')) : $toRaw, " \t\r\n,;") !== '';
    $to  = $pick($toRaw);
    $cc  = $pick($input['ccEmails'] ?? [], true);
    $bcc = $pick($input['bccEmails'] ?? [], true);

    $senderEmail = trim($senderEmail);
    if (!$toGiven && ($cc || $bcc) && mailSendIsPlainAddress($senderEmail)) {
        $to = [$senderEmail];
        $notSender = fn($e) => strcasecmp($e, $senderEmail) !== 0;
        $cc  = array_values(array_filter($cc, $notSender));
        $bcc = array_values(array_filter($bcc, $notSender));
    }
    return ['to' => $to, 'cc' => $cc, 'bcc' => $bcc, 'invalid' => array_values(array_unique($invalid))];
}

/**
 * Adressen in einem Text (z. B. Fehlermeldung des Providers) für logs/mail.log unkenntlich
 * machen — nur ganze Adressen (nicht „a@x.org" in „aa@x.org"), Groß-/Kleinschreibung egal.
 */
function mailSendMaskAddresses(string $text, array $addresses, string $mask = '[bcc]'): string {
    usort($addresses, fn($a, $b) => strlen((string)$b) <=> strlen((string)$a));
    foreach ($addresses as $a) {
        $a = (string)$a;
        if ($a === '') continue;
        $text = preg_replace('/(?<![A-Za-z0-9.!#$%&\'*+\/=?^_`{|}~-])' . preg_quote($a, '/')
            . '(?![A-Za-z0-9-]|\.[A-Za-z0-9])/i', $mask, $text);
    }
    return $text;
}

/** Empfänger für logs/mail.log: To und Cc mit Adresse, Bcc nur als Anzahl. */
function mailSendRecipientsForLog(array $to, array $cc, array $bcc): string {
    return 'to=' . implode(',', $to)
        . ($cc ? ' cc=' . implode(',', $cc) : '')
        . ($bcc ? ' bcc=' . count($bcc) : '');
}

/** Abgelehnte Empfänger für die DENIED-Zeile in logs/mail.log: To/Cc mit Adresse, Bcc nur als Anzahl. */
function mailSendBlockedForLog(array $blocked, array $bcc): string {
    $bccKeys = array_flip(array_map('strtolower', $bcc));
    $shown = array_filter($blocked, fn($e) => !isset($bccKeys[strtolower($e)]));
    $hidden = count($blocked) - count($shown);
    return 'to=' . implode(',', $shown) . ($hidden ? ' bcc=' . $hidden : '');
}

/** admin_email kann mehrere Adressen enthalten („a@x, b@y"). */
function mailSendSplitAddresses(string $value): array {
    return array_values(array_filter(array_map('trim', preg_split('/[,;]+/', $value) ?: [])));
}

/**
 * Darf eine /uploads/…-URL (egal welcher Host) als Anhang gelesen werden?
 * Nicht erlaubte Ordner (Belege, Profilfotos, Job-Dateien, …) → false.
 * URLs außerhalb /uploads/ → true (entscheidet der übrige Resolver).
 */
function mailSendUploadPathAllowed(string $urlPath): bool {
    // Dekodiert + doppelte Slashes zusammengefasst, Groß-/Kleinschreibung egal, „."/„.."-Segmente
    // nie — sonst kämen „//uploads/…", „/UPLOADS/…" oder „/x/../uploads/…" am Check vorbei
    // und über den HTTP-Fallback durch.
    $path = preg_replace('#/+#', '/', rawurldecode($urlPath));
    $segments = explode('/', $path);
    if (in_array('..', $segments, true) || in_array('.', $segments, true)) return false;
    if (!preg_match('#^/uploads/(.+)$#i', $path, $m)) return true;
    $parts = explode('/', $m[1]);
    if (count($parts) < 2) return false;
    $dir = $parts[0];
    return in_array($dir, MAIL_SEND_UPLOAD_DIRS, true) || preg_match('/^\d+$/', $dir) === 1;
}
