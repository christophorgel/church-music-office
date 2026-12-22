<?php
/**
 * api/vault.php — Passwort-Tresor (15.12.2026, Konzept der Show-Verwaltung).
 *
 * Ende-zu-Ende: Ver- und Entschlüsselt wird NUR im Browser (modules/Settings/Vault/vault-crypto.js, WebCrypto).
 * Hier liegen nur Chiffrate, eingewickelte Schlüssel und öffentliche Schlüssel — nichts davon ist hier lesbar.
 *
 *   Mitglied     hat ein ECDH-Schlüsselpaar (P-256). Der private Schlüssel liegt zweimal eingewickelt hier:
 *                unter dem Tresor-Passwort (PBKDF2-SHA256, 600 000 Runden → AES-256-GCM) und unter dem
 *                Wiederherstellungsschlüssel (32 Zufallsbytes, nur ausgedruckt beim Mitglied).
 *   Tresorschlüssel  ein AES-256-Schlüssel für alle Einträge, je Mitglied per ECIES an dessen öffentlichen
 *                Schlüssel eingewickelt. Freischalten (Owner = oberster Admin) wickelt ihn im Browser des Owners
 *                für den neuen öffentlichen Schlüssel ein — das Tresor-Passwort des anderen braucht dafür niemand.
 *
 * Zweite Stufe (nur für den Tresor): Passkey (WebAuthn, api/vault-webauthn.php) oder Code-App (TOTP,
 * api/vault-totp.php), dazu 10 Ersatzcodes. Chiffrate und eingewickelte Schlüssel gibt es nur, wenn die zweite
 * Stufe in DIESER Sitzung frisch bestätigt ist: 10 Minuten zum Lesen, 30 Minuten zum Schreiben. Kein Schalter
 * zum Überspringen. Fehlversuche: höchstens 5 in 10 Minuten je Konto.
 *
 * Zugriff: oberster Admin (Owner) und Personen mit Zeile in VaultMembers. VaultLog protokolliert Aktionen ohne Inhalte.
 */
require_once __DIR__ . '/endpoint-bootstrap.php';
require_once __DIR__ . '/auth-secret.php';
require_once __DIR__ . '/vault-totp.php';
require_once __DIR__ . '/vault-webauthn.php';

['user' => $user, 'pdo' => $pdo] = apiBootstrap(['csrf' => 'write', 'methods' => ['GET', 'POST']]);
$pdo->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION);
header('Cache-Control: no-store');

const VAULT_READ = 600;
const VAULT_WRITE = 1800;
const VAULT_BACKUP_CODES = 10;
const VAULT_MAX_FAILS = 5;

$uid = (int)($user['id'] ?? 0);
require_once __DIR__ . '/user-restrictions.php';
$isOwner = !empty($user['permissions']['Admin']) && !hasRestrictions(userRestrictions($uid)) && empty($_SESSION['scope']);

function vOut(array $d, int $code = 200): never { http_response_code($code); echo json_encode($d, JSON_UNESCAPED_UNICODE); exit; }
function vFail(string $msg, int $code = 400, array $extra = []): never { vOut(['error' => $msg] + $extra, $code); }
function vNow(): string { return (new DateTimeImmutable('now', church_tz()))->format('Y-m-d H:i:s'); }
function vLog(PDO $pdo, int $uid, string $action, ?int $target = null): void {
    $pdo->prepare("INSERT INTO VaultLog (UserID, Action, Target, at) VALUES (?, ?, ?, ?)")->execute([$uid, $action, $target, vNow()]);
}
function vMember(PDO $pdo, int $uid): ?array {
    $st = $pdo->prepare("SELECT * FROM VaultMembers WHERE UserID = ?"); $st->execute([$uid]);
    return $st->fetch(PDO::FETCH_ASSOC) ?: null;
}
function vFactor(PDO $pdo, int $uid): ?array {
    $st = $pdo->prepare("SELECT * FROM VaultSecondFactor WHERE UserID = ?"); $st->execute([$uid]);
    return $st->fetch(PDO::FETCH_ASSOC) ?: null;
}
function vHost(): string {
    $h = strtolower(preg_replace('/:\d+$/', '', (string)($_SERVER['HTTP_HOST'] ?? '')));
    if (!preg_match('/^[a-z0-9.-]+\.church-management\.com$/', $h)) vFail('Unknown host', 400);
    return $h;
}
function vPasskeys(PDO $pdo, int $uid, ?string $rp = null): array {
    $sql = "SELECT id, RpId, CredentialId, PublicKeyPem, Alg, SignCount, Name, created_at, last_used FROM VaultPasskeys WHERE UserID = ?";
    $args = [$uid];
    if ($rp !== null) { $sql .= " AND RpId = ?"; $args[] = $rp; }
    $st = $pdo->prepare($sql . " ORDER BY id"); $st->execute($args);
    return $st->fetchAll(PDO::FETCH_ASSOC);
}
function vHasFactor(PDO $pdo, int $uid): bool {
    $f = vFactor($pdo, $uid);
    return ($f && (int)$f['TotpActive'] === 1) || count(vPasskeys($pdo, $uid)) > 0;
}
// TOTP-Geheimnis versiegelt (Schlüssel aus dem Auth-Secret der Installation, wie api/user-gmail.php)
function vKey(): string { return hash('sha256', churchAuthSecret() . '|vault-totp', true); }
function vSeal(string $p): string { $iv = random_bytes(12); $tag = ''; $c = openssl_encrypt($p, 'aes-256-gcm', vKey(), OPENSSL_RAW_DATA, $iv, $tag); return base64_encode($iv . $tag . $c); }
function vOpen(?string $s): string {
    $r = base64_decode((string)$s, true); if ($r === false || strlen($r) < 29) return '';
    $p = openssl_decrypt(substr($r, 28), 'aes-256-gcm', vKey(), OPENSSL_RAW_DATA, substr($r, 0, 12), substr($r, 12, 16));
    return $p === false ? '' : $p;
}
function vBackupHash(string $c): string { return hash('sha256', strtoupper(preg_replace('/[^A-Za-z0-9]/', '', $c))); }
/** Zehn neue Ersatzcodes (Klartext nur in dieser Antwort). */
function vNewBackupCodes(PDO $pdo, int $uid): array {
    $codes = []; $hashes = [];
    $abc = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    for ($i = 0; $i < VAULT_BACKUP_CODES; $i++) {
        $c = ''; for ($j = 0; $j < 10; $j++) $c .= $abc[random_int(0, strlen($abc) - 1)];
        $c = substr($c, 0, 5) . '-' . substr($c, 5);
        $codes[] = $c; $hashes[] = vBackupHash($c);
    }
    $pdo->prepare("INSERT INTO VaultSecondFactor (UserID, BackupCodes) VALUES (?, ?) ON DUPLICATE KEY UPDATE BackupCodes = VALUES(BackupCodes)")
        ->execute([$uid, json_encode($hashes)]);
    return $codes;
}
/** Erster Weg eingerichtet → Ersatzcodes, falls es noch keine gibt. */
function vBackupIfNone(PDO $pdo, int $uid): array {
    $f = vFactor($pdo, $uid);
    $have = $f ? (json_decode((string)$f['BackupCodes'], true) ?: []) : [];
    return $have ? [] : vNewBackupCodes($pdo, $uid);
}
// Frische der zweiten Stufe in der Sitzung — gebunden an Konto und Anmeldung
function vFreshAge(int $uid): ?int {
    $m = $_SESSION['vault_fresh'] ?? null;
    if (!is_array($m) || (int)($m['uid'] ?? 0) !== $uid || (int)($m['login'] ?? -1) !== (int)($_SESSION['login_time'] ?? 0)) return null;
    $a = time() - (int)($m['t'] ?? 0);
    return $a >= 0 ? $a : null;
}
function vFresh(int $uid, int $limit): bool { $a = vFreshAge($uid); return $a !== null && $a <= $limit; }
function vMarkFresh(int $uid): void { $_SESSION['vault_fresh'] = ['t' => time(), 'uid' => $uid, 'login' => (int)($_SESSION['login_time'] ?? 0)]; }
function vNeedFresh(int $uid, int $limit): void {
    if (!vFresh($uid, $limit)) vFail('Please confirm with your passkey or code first.', 401, ['needsSecondFactor' => true]);
}
function vTooManyFails(PDO $pdo, int $uid): bool {
    $st = $pdo->prepare("SELECT COUNT(*) FROM VaultLog WHERE UserID = ? AND Action = 'factor-fail' AND at > ?");
    $st->execute([$uid, (new DateTimeImmutable(vNow(), church_tz()))->modify('-10 minutes')->format('Y-m-d H:i:s')]);
    return (int)$st->fetchColumn() >= VAULT_MAX_FAILS;
}
function vJsonField($v, int $max = 20000): string {
    $s = is_string($v) ? $v : json_encode($v);
    if (!is_string($s) || $s === '' || strlen($s) > $max || !is_array(json_decode($s, true))) vFail('Invalid key data');
    return $s;
}
function vB64(string $s, int $max = 4096): string {
    if ($s === '' || strlen($s) > $max || !preg_match('/^[A-Za-z0-9_\-+\/=]+$/', $s)) vFail('Invalid data');
    return $s;
}

// ── Zugang ───────────────────────────────────────────────────────────────────────────────
$me = vMember($pdo, $uid);
if ($isOwner && !$me) {
    $pdo->prepare("INSERT IGNORE INTO VaultMembers (UserID, GrantedBy, GrantedAt) VALUES (?, ?, ?)")->execute([$uid, $uid, vNow()]);
    $me = vMember($pdo, $uid);
}
if (!$me) vFail('The password vault is not shared with you.', 403);

$method = $_SERVER['REQUEST_METHOD'];
$in = $method === 'POST' ? (json_decode(file_get_contents('php://input'), true) ?: []) : $_GET;
$action = (string)($in['action'] ?? 'status');

try {
    switch ($action) {

    case 'status': {
        $f = vFactor($pdo, $uid);
        $initialized = (int)$pdo->query("SELECT COUNT(*) FROM VaultMembers WHERE WrappedVaultKey IS NOT NULL")->fetchColumn() > 0;
        $age = vFreshAge($uid);
        $pk = array_map(fn($p) => ['id' => (int)$p['id'], 'name' => $p['Name'], 'here' => $p['RpId'] === vHost(),
                                   'created' => $p['created_at'], 'lastUsed' => $p['last_used']], vPasskeys($pdo, $uid));
        $pending = 0;
        if ($isOwner && $me['WrappedVaultKey'] !== null) {
            $pending = (int)$pdo->query("SELECT COUNT(*) FROM VaultMembers WHERE PublicKey IS NOT NULL AND WrappedVaultKey IS NULL")->fetchColumn();
        }
        vOut([
            'owner' => $isOwner,
            'initialized' => $initialized,
            'setup' => $me['PublicKey'] !== null,
            'hasKey' => $me['WrappedVaultKey'] !== null,
            'factors' => [
                'totp' => $f && (int)$f['TotpActive'] === 1,
                'passkeys' => $pk,
                'backupLeft' => $f ? count(json_decode((string)$f['BackupCodes'], true) ?: []) : 0,
            ],
            'freshRead' => $age === null ? 0 : max(0, VAULT_READ - $age),
            'freshWrite' => $age === null ? 0 : max(0, VAULT_WRITE - $age),
            'pendingMembers' => $pending,
        ]);
    }

    // ── Zweite Stufe ──────────────────────────────────────────────────────────────────────
    case 'totp_begin': {
        if ($method !== 'POST') vFail('POST required', 405);
        $f = vFactor($pdo, $uid);
        if ($f && (int)$f['TotpActive'] === 1) vFail('The code app is already set up. Remove it first.');
        if (vHasFactor($pdo, $uid)) vNeedFresh($uid, VAULT_WRITE);
        $secret = Totp::neuesGeheimnis();
        $pdo->prepare("INSERT INTO VaultSecondFactor (UserID, TotpSecret, TotpActive, LastStep) VALUES (?, ?, 0, 0)
                       ON DUPLICATE KEY UPDATE TotpSecret = VALUES(TotpSecret), TotpActive = 0, LastStep = 0")->execute([$uid, vSeal($secret)]);
        $acct = (string)($user['email'] ?? ('user' . $uid));
        vOut(['secret' => $secret, 'otpauth' => Totp::otpauthUrl($secret, $acct, 'OLQA Vault')]);
    }
    case 'totp_confirm': {
        if ($method !== 'POST') vFail('POST required', 405);
        if (vTooManyFails($pdo, $uid)) vFail('Too many wrong codes. Please wait 10 minutes.', 429);
        $f = vFactor($pdo, $uid);
        if (!$f || (int)$f['TotpActive'] === 1 || !$f['TotpSecret']) vFail('Start the setup again.');
        $step = Totp::pruefe(vOpen($f['TotpSecret']), (string)($in['code'] ?? ''), (int)$f['LastStep']);
        if ($step === null) { vLog($pdo, $uid, 'factor-fail'); vFail('That code is not right. Check the time on your phone and try again.'); }
        $pdo->prepare("UPDATE VaultSecondFactor SET TotpActive = 1, LastStep = ? WHERE UserID = ?")->execute([$step, $uid]);
        $codes = vBackupIfNone($pdo, $uid);
        vMarkFresh($uid); vLog($pdo, $uid, 'totp-added');
        vOut(['ok' => true, 'backupCodes' => $codes]);
    }
    case 'totp_remove': {
        if ($method !== 'POST') vFail('POST required', 405);
        vNeedFresh($uid, VAULT_WRITE);
        if (count(vPasskeys($pdo, $uid)) === 0) vFail('Add a passkey first: you need at least one way to confirm.');
        $pdo->prepare("UPDATE VaultSecondFactor SET TotpSecret = NULL, TotpActive = 0, LastStep = 0 WHERE UserID = ?")->execute([$uid]);
        vLog($pdo, $uid, 'totp-removed'); vOut(['ok' => true]);
    }
    case 'passkey_reg_begin': {
        if ($method !== 'POST') vFail('POST required', 405);
        if (vHasFactor($pdo, $uid)) vNeedFresh($uid, VAULT_WRITE);
        if (count(vPasskeys($pdo, $uid)) >= 10) vFail('At most 10 passkeys.');
        $chal = WebAuthn::b64url(random_bytes(32));
        $_SESSION['vault_chal'] = ['c' => $chal, 'p' => 'reg', 't' => time(), 'name' => mb_substr(trim((string)($in['name'] ?? '')), 0, 120)];
        $exclude = array_map(fn($p) => ['type' => 'public-key', 'id' => $p['CredentialId']], vPasskeys($pdo, $uid, vHost()));
        $name = trim(((string)($user['vorname'] ?? $user['firstName'] ?? '')) . ' ' . ((string)($user['nachname'] ?? $user['lastName'] ?? '')));
        vOut(['publicKey' => [
            'challenge' => $chal,
            'rp' => ['name' => 'OLQA Vault', 'id' => vHost()],
            'user' => ['id' => WebAuthn::b64url(hash('sha256', 'olqa-vault-user-' . $uid, true)), 'name' => (string)($user['email'] ?? ('user' . $uid)), 'displayName' => $name !== '' ? $name : (string)($user['email'] ?? 'OLQA')],
            'pubKeyCredParams' => [['type' => 'public-key', 'alg' => -7], ['type' => 'public-key', 'alg' => -257]],
            'authenticatorSelection' => ['residentKey' => 'preferred', 'userVerification' => 'required'],
            'attestation' => 'none', 'timeout' => 120000, 'excludeCredentials' => $exclude,
        ]]);
    }
    case 'passkey_reg_finish': {
        if ($method !== 'POST') vFail('POST required', 405);
        $c = $_SESSION['vault_chal'] ?? null; unset($_SESSION['vault_chal']);
        if (!is_array($c) || $c['p'] !== 'reg' || time() - (int)$c['t'] > 300) vFail('The request expired. Please try again.');
        if (vHasFactor($pdo, $uid)) vNeedFresh($uid, VAULT_WRITE);
        try {
            $r = WebAuthn::registrierung(WebAuthn::b64urlDecode((string)($in['clientDataJSON'] ?? '')), WebAuthn::b64urlDecode((string)($in['attestationObject'] ?? '')),
                                         $c['c'], 'https://' . vHost(), vHost());
        } catch (WebAuthnFehler $e) { error_log('[vault] passkey reg: ' . $e->getMessage()); vFail('The passkey could not be checked.'); }
        $name = $c['name'] !== '' ? $c['name'] : 'Passkey ' . (new DateTimeImmutable(vNow(), church_tz()))->format('n/j/Y');
        $pdo->prepare("INSERT INTO VaultPasskeys (UserID, RpId, CredentialId, PublicKeyPem, Alg, SignCount, Name, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
            ->execute([$uid, vHost(), $r['credentialId'], $r['publicKey'], $r['algorithmus'], $r['zaehler'], $name, vNow()]);
        $codes = vBackupIfNone($pdo, $uid);
        vMarkFresh($uid); vLog($pdo, $uid, 'passkey-added');
        vOut(['ok' => true, 'backupCodes' => $codes]);
    }
    case 'passkey_remove': {
        if ($method !== 'POST') vFail('POST required', 405);
        vNeedFresh($uid, VAULT_WRITE);
        $f = vFactor($pdo, $uid);
        if (count(vPasskeys($pdo, $uid)) <= 1 && !($f && (int)$f['TotpActive'] === 1)) vFail('This is your only way to confirm. Add another one first.');
        $pdo->prepare("DELETE FROM VaultPasskeys WHERE id = ? AND UserID = ?")->execute([(int)($in['id'] ?? 0), $uid]);
        vLog($pdo, $uid, 'passkey-removed'); vOut(['ok' => true]);
    }
    case 'passkey_auth_begin': {
        if ($method !== 'POST') vFail('POST required', 405);
        $keys = vPasskeys($pdo, $uid, vHost());
        if (!$keys) vFail('No passkey for this website yet.');
        $chal = WebAuthn::b64url(random_bytes(32));
        $_SESSION['vault_chal'] = ['c' => $chal, 'p' => 'auth', 't' => time()];
        vOut(['publicKey' => ['challenge' => $chal, 'rpId' => vHost(), 'userVerification' => 'required', 'timeout' => 120000,
                              'allowCredentials' => array_map(fn($p) => ['type' => 'public-key', 'id' => $p['CredentialId']], $keys)]]);
    }
    case 'passkey_auth_finish': {
        if ($method !== 'POST') vFail('POST required', 405);
        $c = $_SESSION['vault_chal'] ?? null; unset($_SESSION['vault_chal']);
        if (!is_array($c) || $c['p'] !== 'auth' || time() - (int)$c['t'] > 300) vFail('The request expired. Please try again.');
        $id = rtrim((string)($in['id'] ?? ''), '=');
        $key = null;
        foreach (vPasskeys($pdo, $uid, vHost()) as $p) if (hash_equals($p['CredentialId'], $id)) { $key = $p; break; }
        if (!$key) { vLog($pdo, $uid, 'factor-fail'); vFail('Unknown passkey.'); }
        try {
            $count = WebAuthn::anmeldung(WebAuthn::b64urlDecode((string)($in['clientDataJSON'] ?? '')), WebAuthn::b64urlDecode((string)($in['authenticatorData'] ?? '')),
                                         WebAuthn::b64urlDecode((string)($in['signature'] ?? '')), $c['c'], 'https://' . vHost(), vHost(), $key['PublicKeyPem'], (int)$key['SignCount']);
        } catch (WebAuthnFehler $e) { error_log('[vault] passkey auth: ' . $e->getMessage()); vLog($pdo, $uid, 'factor-fail'); vFail('The passkey could not be confirmed.'); }
        $pdo->prepare("UPDATE VaultPasskeys SET SignCount = ?, last_used = ? WHERE id = ?")->execute([$count, vNow(), (int)$key['id']]);
        vMarkFresh($uid); vLog($pdo, $uid, 'confirmed');
        vOut(['ok' => true]);
    }
    case 'verify_code': {
        if ($method !== 'POST') vFail('POST required', 405);
        if (vTooManyFails($pdo, $uid)) vFail('Too many wrong codes. Please wait 10 minutes.', 429);
        $f = vFactor($pdo, $uid);
        $code = trim((string)($in['code'] ?? ''));
        $ok = false;
        if ($f && preg_match('/^\d{6}$/', preg_replace('/\s+/', '', $code))) {
            if ((int)$f['TotpActive'] === 1) {
                $step = Totp::pruefe(vOpen($f['TotpSecret']), $code, (int)$f['LastStep']);
                if ($step !== null) {
                    $st = $pdo->prepare("UPDATE VaultSecondFactor SET LastStep = ? WHERE UserID = ? AND LastStep < ?");
                    $st->execute([$step, $uid, $step]);
                    $ok = $st->rowCount() === 1;
                }
            }
        } elseif ($f) {
            $list = json_decode((string)$f['BackupCodes'], true) ?: [];
            $h = vBackupHash($code); $rest = []; $hit = false;
            foreach ($list as $x) { if (!$hit && hash_equals($x, $h)) { $hit = true; continue; } $rest[] = $x; }
            if ($hit) {
                $st = $pdo->prepare("UPDATE VaultSecondFactor SET BackupCodes = ? WHERE UserID = ? AND BackupCodes = ?");
                $st->execute([json_encode($rest), $uid, $f['BackupCodes']]);
                $ok = $st->rowCount() === 1;
                if ($ok) vLog($pdo, $uid, 'backup-code-used');
            }
        }
        if (!$ok) { vLog($pdo, $uid, 'factor-fail'); vFail('That code is not right.'); }
        vMarkFresh($uid); vLog($pdo, $uid, 'confirmed');
        vOut(['ok' => true]);
    }
    case 'backup_new': {
        if ($method !== 'POST') vFail('POST required', 405);
        vNeedFresh($uid, VAULT_WRITE);
        if (!vHasFactor($pdo, $uid)) vFail('Set up a passkey or code app first.');
        $codes = vNewBackupCodes($pdo, $uid); vLog($pdo, $uid, 'backup-codes-new');
        vOut(['backupCodes' => $codes]);
    }
    case 'lock': {
        unset($_SESSION['vault_fresh'], $_SESSION['vault_chal']);
        vOut(['ok' => true]);
    }
    }

    // ── Ab hier: Tresor selbst — immer mit eingerichteter und frisch bestätigter zweiter Stufe ──────────────
    if (!vHasFactor($pdo, $uid)) vFail('Set up a passkey or code app first.', 403, ['needsFactorSetup' => true]);
    $write = $method === 'POST';
    vNeedFresh($uid, $write ? VAULT_WRITE : VAULT_READ);

    switch ($action) {
    case 'setup': {   // eigenes Schlüsselpaar hinterlegen (erstmalig oder nach Zurücksetzen durch den Owner)
        if (!$write) vFail('POST required', 405);
        if ($me['PublicKey'] !== null) vFail('Your vault password is already set.');
        $pub = vJsonField($in['publicKey'] ?? null, 2000);
        $pw = vJsonField($in['privWrapPw'] ?? null);
        $rec = vJsonField($in['privWrapRec'] ?? null);
        $pdo->prepare("UPDATE VaultMembers SET PublicKey = ?, PrivWrapPw = ?, PrivWrapRec = ?, WrappedVaultKey = NULL, SetupAt = ?, KeyAt = NULL WHERE UserID = ? AND PublicKey IS NULL")
            ->execute([$pub, $pw, $rec, vNow(), $uid]);
        vLog($pdo, $uid, 'setup'); vOut(['ok' => true]);
    }
    case 'init': {    // Owner legt den Tresorschlüssel an (nur einmal, solange niemand einen hat)
        if (!$write) vFail('POST required', 405);
        if (!$isOwner) vFail('Only the owner can create the vault.', 403);
        if ($me['PublicKey'] === null) vFail('Set your vault password first.');
        $n = (int)$pdo->query("SELECT COUNT(*) FROM VaultMembers WHERE WrappedVaultKey IS NOT NULL")->fetchColumn()
           + (int)$pdo->query("SELECT COUNT(*) FROM VaultItems")->fetchColumn();
        if ($n > 0) vFail('The vault already exists.');
        $pdo->prepare("UPDATE VaultMembers SET WrappedVaultKey = ?, KeyAt = ? WHERE UserID = ?")->execute([vJsonField($in['wrappedVaultKey'] ?? null, 4000), vNow(), $uid]);
        vLog($pdo, $uid, 'init'); vOut(['ok' => true]);
    }
    case 'keys': {
        vLog($pdo, $uid, 'unlock-keys');
        vOut(['publicKey' => $me['PublicKey'], 'privWrapPw' => $me['PrivWrapPw'], 'wrappedVaultKey' => $me['WrappedVaultKey']]);
    }
    case 'recovery': {
        vLog($pdo, $uid, 'recovery-keys');
        vOut(['privWrapRec' => $me['PrivWrapRec'], 'wrappedVaultKey' => $me['WrappedVaultKey']]);
    }
    case 'change_password': {
        if (!$write) vFail('POST required', 405);
        if ($me['PublicKey'] === null) vFail('Set your vault password first.');
        $pdo->prepare("UPDATE VaultMembers SET PrivWrapPw = ? WHERE UserID = ?")->execute([vJsonField($in['privWrapPw'] ?? null), $uid]);
        vLog($pdo, $uid, 'password-changed'); vOut(['ok' => true]);
    }
    case 'items': {
        if ($me['WrappedVaultKey'] === null) vFail('You do not have the vault key yet.', 403);
        $rows = $pdo->query("SELECT i.id, i.Iv, i.Ciphertext, i.modified_at, TRIM(CONCAT(COALESCE(b.Vorname,''),' ',COALESCE(b.Nachname,''))) AS modifiedBy
                             FROM VaultItems i LEFT JOIN Benutzer b ON b.id = i.modified_by ORDER BY i.id")->fetchAll(PDO::FETCH_ASSOC);
        vLog($pdo, $uid, 'read');
        vOut(['items' => $rows]);
    }
    case 'save': {
        if (!$write) vFail('POST required', 405);
        if ($me['WrappedVaultKey'] === null) vFail('You do not have the vault key yet.', 403);
        $iv = vB64((string)($in['iv'] ?? ''), 32);
        $ct = vB64((string)($in['ct'] ?? ''), 200000);
        $id = (int)($in['id'] ?? 0);
        if ($id) {
            $st = $pdo->prepare("UPDATE VaultItems SET Iv = ?, Ciphertext = ?, modified_at = ?, modified_by = ? WHERE id = ?");
            $st->execute([$iv, $ct, vNow(), $uid, $id]);
            if ($st->rowCount() === 0 && !$pdo->query("SELECT 1 FROM VaultItems WHERE id = " . $id)->fetchColumn()) vFail('Not found', 404);
        } else {
            $pdo->prepare("INSERT INTO VaultItems (Iv, Ciphertext, created_at, created_by, modified_at, modified_by) VALUES (?, ?, ?, ?, ?, ?)")
                ->execute([$iv, $ct, vNow(), $uid, vNow(), $uid]);
            $id = (int)$pdo->lastInsertId();
        }
        vLog($pdo, $uid, 'save', $id); vOut(['ok' => true, 'id' => $id]);
    }
    case 'delete': {
        if (!$write) vFail('POST required', 405);
        if ($me['WrappedVaultKey'] === null) vFail('You do not have the vault key yet.', 403);
        $id = (int)($in['id'] ?? 0);
        $pdo->prepare("DELETE FROM VaultItems WHERE id = ?")->execute([$id]);
        vLog($pdo, $uid, 'delete', $id); vOut(['ok' => true]);
    }

    // ── Owner: Zugang verwalten ───────────────────────────────────────────────────────────
    case 'members': {
        if (!$isOwner) vFail('Only the owner manages access.', 403);
        $rows = $pdo->query("SELECT b.id, TRIM(CONCAT(COALESCE(b.Vorname,''),' ',COALESCE(b.Nachname,''))) AS name, b.Email AS email,
                                    m.UserID IS NOT NULL AS member, m.PublicKey, m.WrappedVaultKey IS NOT NULL AS hasKey, m.GrantedAt, m.SetupAt
                             FROM Benutzer b LEFT JOIN VaultMembers m ON m.UserID = b.id
                             WHERE COALESCE(b.Archive, 0) = 0 OR m.UserID IS NOT NULL
                             ORDER BY m.UserID IS NULL, b.Vorname, b.Nachname")->fetchAll(PDO::FETCH_ASSOC);
        vOut(['members' => array_map(fn($r) => ['id' => (int)$r['id'], 'name' => $r['name'], 'email' => $r['email'], 'member' => (bool)$r['member'],
            'setup' => $r['PublicKey'] !== null, 'publicKey' => $r['PublicKey'], 'hasKey' => (bool)$r['hasKey'], 'grantedAt' => $r['GrantedAt'], 'self' => (int)$r['id'] === $uid], $rows)]);
    }
    case 'grant': {
        if (!$write || !$isOwner) vFail('Only the owner manages access.', 403);
        $t = (int)($in['userId'] ?? 0);
        $st = $pdo->prepare("SELECT id FROM Benutzer WHERE id = ?"); $st->execute([$t]);
        if (!$st->fetchColumn()) vFail('Unknown user', 404);
        $pdo->prepare("INSERT IGNORE INTO VaultMembers (UserID, GrantedBy, GrantedAt) VALUES (?, ?, ?)")->execute([$t, $uid, vNow()]);
        vLog($pdo, $uid, 'grant', $t); vOut(['ok' => true]);
    }
    case 'revoke':
    case 'reset': {
        if (!$write || !$isOwner) vFail('Only the owner manages access.', 403);
        $t = (int)($in['userId'] ?? 0);
        if ($t === $uid) vFail('You cannot do this for yourself.');
        if ($action === 'revoke') $pdo->prepare("DELETE FROM VaultMembers WHERE UserID = ?")->execute([$t]);
        else $pdo->prepare("UPDATE VaultMembers SET PublicKey = NULL, PrivWrapPw = NULL, PrivWrapRec = NULL, WrappedVaultKey = NULL, SetupAt = NULL, KeyAt = NULL WHERE UserID = ?")->execute([$t]);
        vLog($pdo, $uid, $action, $t); vOut(['ok' => true]);
    }
    case 'wrap': {   // Owner gibt den Tresorschlüssel an ein Mitglied, das sein Passwort gesetzt hat
        if (!$write || !$isOwner) vFail('Only the owner manages access.', 403);
        if ($me['WrappedVaultKey'] === null) vFail('Unlock the vault first.');
        $t = (int)($in['userId'] ?? 0);
        $st = $pdo->prepare("UPDATE VaultMembers SET WrappedVaultKey = ?, KeyAt = ? WHERE UserID = ? AND PublicKey IS NOT NULL AND WrappedVaultKey IS NULL");
        $st->execute([vJsonField($in['wrappedVaultKey'] ?? null, 4000), vNow(), $t]);
        if ($st->rowCount() !== 1) vFail('This person has not set a vault password yet, or already has access.');
        vLog($pdo, $uid, 'wrap', $t); vOut(['ok' => true]);
    }
    }
    vFail('Unknown action');
} catch (Throwable $e) {
    error_log('[vault] ' . $action . ': ' . $e->getMessage());
    vFail('Server error', 500);
}
