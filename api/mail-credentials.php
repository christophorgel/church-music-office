<?php
/**
 * api/mail-credentials.php — Mail-Zugänge aus Settings → Email Sending (nur Admins ändern sie).
 *
 * Liegen im beschreibbaren Secrets-Ordner der Instanz (church_instance_secrets_dir), nie in der
 * DB und nie im Browser:
 *   mail-settings.json      { provider, from_name, reply_to, reply_to_all, google_login_user,
 *                             smtp: {host, port, security, username, password, from_email}, saved_at, saved_by }
 *   google_login_user = BenutzerID, deren „Sign in with Google"-Zugang das Standardkonto ist (GoogleAuth).
 *
 * provider aus mail-settings.json schlägt MAIL_PROVIDER aus der .env (mail-helper.php
 * churchMailProvider()). Ohne gespeicherten provider gilt weiter die .env.
 */

require_once __DIR__ . '/env-loader.php';

const MAIL_PROVIDERS = ['google', 'microsoft', 'smtp'];
const MAIL_SMTP_SECURITY = ['starttls', 'ssl', 'none'];

function mail_settings_file(): string {
    return church_instance_secrets_dir() . '/mail-settings.json';
}


function mail_read_json(string $file): array {
    if (!is_readable($file)) return [];
    $d = json_decode((string)file_get_contents($file), true);
    return is_array($d) ? $d : [];
}

/** Atomar schreiben, nur für den Besitzer lesbar (wie ai_save_key). */
function mail_write_json(string $file, array $data): void {
    $dir = dirname($file);
    if (!is_dir($dir) || !is_writable($dir)) {
        throw new RuntimeException('Secrets folder of this instance is not writable');
    }
    $tmp = $file . '.' . bin2hex(random_bytes(6)) . '.tmp';   // eigener Name je Schreibvorgang
    $old = umask(0077);
    try {
        if (file_put_contents($tmp, json_encode($data, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE), LOCK_EX) === false) {
            @unlink($tmp);   // keine halben Dateien mit Zugangsdaten liegen lassen
            throw new RuntimeException('Could not write ' . basename($file));
        }
    } finally {
        umask($old);
    }
    chmod($tmp, 0600);
    if (!rename($tmp, $file)) { @unlink($tmp); throw new RuntimeException('Could not write ' . basename($file)); }
}

/**
 * Lesen-Ändern-Schreiben unter exklusiver Sperre (<datei>.lock), damit zwei gleichzeitige
 * Requests (zwei Admins, Token-Refresh im Cron) sich nicht gegenseitig überschreiben.
 */
function mail_locked(string $file, callable $fn) {
    $dir = dirname($file);
    if (!is_dir($dir) || !is_writable($dir)) {
        throw new RuntimeException('Secrets folder of this instance is not writable');
    }
    $old = umask(0077);
    $lock = fopen($file . '.lock', 'c');
    umask($old);
    if (!$lock || !flock($lock, LOCK_EX)) {
        if ($lock) fclose($lock);
        throw new RuntimeException('Could not lock ' . basename($file));
    }
    try {
        return $fn();
    } finally {
        flock($lock, LOCK_UN);
        fclose($lock);
    }
}

// ─────────────── Einstellungen (Provider, Absendername, SMTP) ───────────────

function mail_settings(): array {
    return mail_read_json(mail_settings_file());
}

/**
 * Einstellungen ändern: $mutate bekommt die aktuellen Einstellungen und liefert die Änderungen
 * (null = Schlüssel löschen); Prüfungen darin laufen unter derselben Sperre. → neue Einstellungen
 */
function mail_update_settings(callable $mutate, string $savedBy): array {
    $file = mail_settings_file();
    return mail_locked($file, function () use ($file, $mutate, $savedBy) {
        $s = mail_read_json($file);
        foreach ($mutate($s) as $k => $v) {
            if ($v === null) unset($s[$k]); else $s[$k] = $v;
        }
        $s['saved_at'] = church_now()->format('c');
        $s['saved_by'] = $savedBy;
        mail_write_json($file, $s);
        return $s;
    });
}

/** Übernimmt $changes (null = Schlüssel löschen) und liefert die neuen Einstellungen. */
function mail_save_settings(array $changes, string $savedBy): array {
    return mail_update_settings(fn() => $changes, $savedBy);
}

/** Im UI gewählter Provider ('' = keiner gewählt → .env entscheidet). */
function mail_chosen_provider(): string {
    $p = (string)(mail_settings()['provider'] ?? '');
    return in_array($p, MAIL_PROVIDERS, true) ? $p : '';
}

/** Absendername für Gmail und SMTP ('' = keiner); Microsoft 365 nutzt MS_MAIL_FROM_NAME. */
function mail_from_name(): string {
    return trim((string)(mail_settings()['from_name'] ?? ''));
}

/**
 * Antwortadresse (Reply-To) aller Mails ('' = keine, Antworten gehen an den Absender). Ist sie in
 * den Settings gespeichert, gilt sie — auch leer; sonst .env MAIL_REPLY_TO bzw. GMAIL_REPLY_TO.
 */
function mail_reply_to(): string {
    $s = mail_settings();
    if (array_key_exists('reply_to', $s)) return trim((string)$s['reply_to']);
    return trim((string)($_ENV['MAIL_REPLY_TO'] ?? $_ENV['GMAIL_REPLY_TO'] ?? ''));
}

/** Woher mail_reply_to() kommt: 'settings' oder 'server' (.env). */
function mail_reply_to_source(): string {
    return array_key_exists('reply_to', mail_settings()) ? 'settings' : 'server';
}

/** Gilt die Antwortadresse auch für Mails, die jemand selbst verschickt? (Standard: ja) */
function mail_reply_to_all(): bool {
    return (bool)(mail_settings()['reply_to_all'] ?? true);
}

/**
 * Reply-To einer Mail, die ein Nutzer selbst verschickt (Kantoren-/Service-Mail): ohne
 * „für alle Mails" antworten die Empfänger dem Absender, sonst gilt mail_reply_to().
 */
function mail_reply_to_for_sender(string $senderEmail): string {
    $senderEmail = trim($senderEmail);
    if (!mail_reply_to_all() && filter_var($senderEmail, FILTER_VALIDATE_EMAIL)) return $senderEmail;
    return mail_reply_to();
}

/** Gespeicherte SMTP-Zugangsdaten ([] wenn keine). */
function mail_smtp_config(): array {
    $c = mail_settings()['smtp'] ?? [];
    return is_array($c) ? $c : [];
}
