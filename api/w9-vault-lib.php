<?php
/**
 * api/w9-vault-lib.php — verschlüsselte Ablage der W-9-Formulare (seit 18.11.2026).
 *
 * - Dateien liegen in olqa-data/w9/ (Ordner 0700, Dateien 0600, außerhalb jedes Web-Ordners), Name zufällig.
 * - Inhalt: "W9V1" + 24-Byte-Nonce + XChaCha20-Poly1305 (libsodium). Associated Data bindet die Datei an
 *   Person und Dateinamen — eine vertauschte oder veränderte Datei lässt sich nicht entschlüsseln.
 * - Schlüssel: 32 Byte, base64, in einer eigenen Datei außerhalb der App-Ordner und der .env
 *   (W9_KEY_FILE, Standard /var/www/vhosts/church-management.com/.secrets-w9/w9.key, 0400).
 *   Ohne Schlüssel gibt es weder Hochladen noch Öffnen — es wird nie unverschlüsselt gespeichert.
 * - Die DB (W9Documents) hält nur Metadaten + SHA-256 des Klartexts, nie Steuernummern.
 */

const W9_MAGIC = 'W9V1';
const W9_MAX_BYTES = 8 * 1024 * 1024;
const W9_TYPES = ['application/pdf' => 'pdf', 'image/jpeg' => 'jpg', 'image/png' => 'png'];

function w9KeyFile(): string {
    $f = getenv('W9_KEY_FILE') ?: ($_ENV['W9_KEY_FILE'] ?? '');
    return $f ?: '/var/www/vhosts/church-management.com/.secrets-w9/w9.key';
}

function w9Key(): string {
    static $key = null;
    if ($key !== null) return $key;
    $raw = @file_get_contents(w9KeyFile());
    $k = $raw === false ? false : base64_decode(trim($raw), true);
    if ($k === false || strlen($k) !== SODIUM_CRYPTO_AEAD_XCHACHA20POLY1305_IETF_KEYBYTES) {
        throw new RuntimeException('W-9 key missing or invalid');
    }
    return $key = $k;
}

function w9Dir(): string {
    $inbox = getenv('APP_INBOX_DIR') ?: ($_ENV['APP_INBOX_DIR'] ?? '');
    $base = $inbox ? dirname(rtrim($inbox, '/')) : dirname(__DIR__, 2) . '/olqa-data';
    $dir = $base . '/w9';
    if (!is_dir($dir) && !@mkdir($dir, 0700, true) && !is_dir($dir)) throw new RuntimeException('W-9 storage missing');
    @chmod($dir, 0700);
    return $dir;
}

function w9Ad(int $benutzerId, string $stored): string {
    return "olqa-w9|$benutzerId|$stored";
}

function w9Encrypt(string $plain, int $benutzerId, string $stored): string {
    $nonce = random_bytes(SODIUM_CRYPTO_AEAD_XCHACHA20POLY1305_IETF_NPUBBYTES);
    return W9_MAGIC . $nonce . sodium_crypto_aead_xchacha20poly1305_ietf_encrypt($plain, w9Ad($benutzerId, $stored), $nonce, w9Key());
}

function w9Decrypt(string $blob, int $benutzerId, string $stored): string {
    $n = SODIUM_CRYPTO_AEAD_XCHACHA20POLY1305_IETF_NPUBBYTES;
    if (strncmp($blob, W9_MAGIC, 4) !== 0 || strlen($blob) < 4 + $n + 16) throw new RuntimeException('W-9 file damaged');
    $plain = sodium_crypto_aead_xchacha20poly1305_ietf_decrypt(substr($blob, 4 + $n), w9Ad($benutzerId, $stored), substr($blob, 4, $n), w9Key());
    if ($plain === false) throw new RuntimeException('W-9 file could not be decrypted');
    return $plain;
}

/** Datei verschlüsselt ablegen (erst temporär, dann atomar umbenennen). Gibt den Dateinamen zurück. */
function w9Store(string $plain, int $benutzerId): string {
    $stored = bin2hex(random_bytes(16)) . '.w9';
    $dir = w9Dir();
    $tmp = $dir . '/.' . $stored . '.tmp';
    $old = umask(0077);
    try {
        if (file_put_contents($tmp, w9Encrypt($plain, $benutzerId, $stored), LOCK_EX) === false) throw new RuntimeException('Could not write W-9');
        @chmod($tmp, 0600);
        if (!rename($tmp, $dir . '/' . $stored)) throw new RuntimeException('Could not store W-9');
    } finally {
        umask($old);
        if (is_file($tmp)) @unlink($tmp);
    }
    return $stored;
}

function w9Read(array $doc): string {
    $path = w9Dir() . '/' . basename((string)$doc['StoredName']);
    $blob = @file_get_contents($path);
    if ($blob === false) throw new RuntimeException('W-9 file missing');
    $plain = w9Decrypt($blob, (int)$doc['BenutzerID'], basename((string)$doc['StoredName']));
    if (!hash_equals((string)$doc['Sha256'], hash('sha256', $plain))) throw new RuntimeException('W-9 checksum mismatch');
    return $plain;
}

/** Verschlüsselte Datei überschreiben und löschen. */
function w9Unlink(string $stored): void {
    $path = w9Dir() . '/' . basename($stored);
    if (!is_file($path)) return;
    $size = filesize($path) ?: 0;
    if ($size > 0 && ($fh = @fopen($path, 'r+b'))) {
        fwrite($fh, random_bytes(min($size, 8 * 1024 * 1024)));
        fflush($fh); fclose($fh);
    }
    @unlink($path);
}

function w9Log(PDO $pdo, array $actor, int $benutzerId, ?int $docId, string $action, ?string $detail = null): void {
    $pdo->prepare("INSERT INTO W9AccessLog (At, BenutzerID, DocID, Action, ActorID, ActorLogin, IP, UserAgent, Detail)
                   VALUES (UTC_TIMESTAMP(), ?, ?, ?, ?, ?, ?, ?, ?)")
        ->execute([$benutzerId, $docId, $action, (int)($actor['id'] ?? 0), mb_substr((string)($actor['email'] ?? 'user'), 0, 64),
                   mb_substr((string)($_SERVER['REMOTE_ADDR'] ?? ''), 0, 45), mb_substr((string)($_SERVER['HTTP_USER_AGENT'] ?? ''), 0, 255),
                   $detail === null ? null : mb_substr($detail, 0, 255)]);
}
