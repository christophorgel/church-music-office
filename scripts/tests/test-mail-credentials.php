<?php
/**
 * scripts/tests/test-mail-credentials.php — Mail-Einstellungen aus Settings → Email Sending.
 *
 * Testet (ohne Netz, ohne DB, in einem Wegwerf-Ordner statt des echten Secrets-Ordners):
 *   1. mail-credentials.php — Lesen/Schreiben, Löschen von Schlüsseln, Rechte 0600, Sperre
 *   2. GoogleAuth           — nur der Google-Login (google_login_user); ohne ihn nie die .env-Keys
 *   4. mail-helper.php      — Provider aus den Settings schlägt MAIL_PROVIDER
 *   5. Reply-To             — Settings vor .env (auch leer), „für alle Mails" vs. an den Absender
 *
 * Braucht eine .env (lokal: APP_SECRETS_PATH=/tmp/x.env mit „X=1").
 * Run: php scripts/tests/test-mail-credentials.php
 */

if (php_sapi_name() !== 'cli') { http_response_code(403); die('CLI only'); }

error_reporting(E_ALL);
ini_set('display_errors', '1');

// Wegwerf-Ordner statt <home>/.secrets-<Instanz> — muss VOR dem Laden gesetzt sein
$tmpDir = sys_get_temp_dir() . '/mail-cred-test-' . bin2hex(random_bytes(4));
mkdir($tmpDir, 0700);
putenv('CHURCH_TEST_SECRETS_DIR=' . $tmpDir);
register_shutdown_function(function () use ($tmpDir) {
    foreach (glob($tmpDir . '/{,.}*', GLOB_BRACE) ?: [] as $f) if (is_file($f)) unlink($f);
    @rmdir($tmpDir);
});

$apiDir = dirname(__DIR__, 2) . '/api';
require_once $apiDir . '/mail-helper.php';
require_once $apiDir . '/GoogleAuth.php';

$pass = 0;
$fail = 0;

function check(string $name, bool $cond, string $detail = ''): void {
    global $pass, $fail;
    if ($cond) { $pass++; echo "  PASS  $name\n"; }
    else       { $fail++; echo "  FAIL  $name" . ($detail !== '' ? " — $detail" : '') . "\n"; }
}

/** Frische GoogleAuth-Instanz (for() merkt sich eine pro Profil und Request). */
function freshGoogleAuth(): GoogleAuth {
    (new ReflectionProperty(GoogleAuth::class, 'instances'))->setValue(null, []);
    return GoogleAuth::for('parish_mail');
}

function resetEnv(): void {
    foreach (['MAIL_PROVIDER', 'GMAIL_SA_KEY_FILE', 'GMAIL_IMPERSONATE', 'GMAIL_CLIENT_ID', 'GMAIL_CLIENT_SECRET',
              'GMAIL_REFRESH_TOKEN', 'GMAIL_FROM', 'GDRIVE_CLIENT_ID', 'GDRIVE_CLIENT_SECRET'] as $k) unset($_ENV[$k]);
}

// ============================================================
// 1) Einstellungen lesen/schreiben
// ============================================================
echo "=== 1) mail-credentials.php ===\n";

check('Override points to the temp folder', church_instance_secrets_dir() === $tmpDir);
check('No settings yet → empty', mail_settings() === [] && mail_chosen_provider() === '' && mail_smtp_config() === []);

$s = mail_save_settings(['provider' => 'smtp', 'from_name' => 'Music', 'smtp' => ['host' => 'smtp.example.org', 'port' => 587]], 'Tester');
check('Save returns merged settings with saved_by', $s['provider'] === 'smtp' && $s['saved_by'] === 'Tester' && !empty($s['saved_at']));
check('Round trip', mail_chosen_provider() === 'smtp' && mail_from_name() === 'Music' && mail_smtp_config()['host'] === 'smtp.example.org');
check('Settings file is 0600', (fileperms(mail_settings_file()) & 0777) === 0600, decoct(fileperms(mail_settings_file()) & 0777));

mail_save_settings(['smtp' => null, 'from_name' => null], 'Tester');
check('null removes keys, others stay', mail_smtp_config() === [] && mail_from_name() === '' && mail_chosen_provider() === 'smtp');
check('No temp files left behind', !glob($tmpDir . '/*.tmp'));

try {
    mail_update_settings(function (array $cur) {
        if (($cur['provider'] ?? '') === 'smtp') throw new DomainException('in use');
        return ['provider' => null];
    }, 'Tester');
    check('Check inside update can refuse', false);
} catch (DomainException $e) {
    check('Check inside update can refuse', mail_chosen_provider() === 'smtp');
}

mail_save_settings(['provider' => 'carrier-pigeon'], 'Tester');
check('Unknown provider value → none chosen', mail_chosen_provider() === '');

// ============================================================
// 2) GoogleAuth — nur der Google-Login (OLQA, 07.10.2026)
// ============================================================
echo "\n=== 2) GoogleAuth ===\n";

resetEnv();
$_ENV['GMAIL_SA_KEY_FILE'] = '/nonexistent/sa.json';
$_ENV['GMAIL_IMPERSONATE'] = 'music@stignatius.example';
$_ENV['GMAIL_CLIENT_ID'] = 'id'; $_ENV['GMAIL_CLIENT_SECRET'] = 'secret'; $_ENV['GMAIL_REFRESH_TOKEN'] = 'r';
mail_save_settings(['google_login_user' => null], 'Tester');
$g = freshGoogleAuth();
check('No login chosen → unconfigured, .env keys are never used', $g->getMode() === 'unconfigured' && !$g->isConfigured());
check('…so "use google" would be refused', !churchMailClient('google')->isConfigured());
check('No old connection file is read', !function_exists('gmail_oauth_token'));

// ============================================================
// 4) Provider-Wahl (mail-helper.php)
// ============================================================
echo "\n=== 4) churchMailProvider ===\n";

resetEnv();
mail_save_settings(['provider' => null], 'Tester');
check('Nothing chosen, no MAIL_PROVIDER → google', churchMailProvider() === 'google');
$_ENV['MAIL_PROVIDER'] = 'Microsoft';
check('MAIL_PROVIDER=microsoft (any case) → microsoft', churchMailProvider() === 'microsoft');
mail_save_settings(['provider' => 'smtp'], 'Tester');
check('Settings choice beats MAIL_PROVIDER', churchMailProvider() === 'smtp');
// churchMailClient() wraps the provider's client (FamilyCopyMail, TestMailGuard): the provider's own class is churchMailClientReal()
check('smtp → SmtpMailClient', churchMailClientReal() instanceof SmtpMailClient);
check('Unconfigured SMTP is not ready', !churchMailClient()->isConfigured());
$r = sendChurchMail(['a@example.org'], 'x', '<p>y</p>');
check('Sending with unconfigured SMTP fails, no fallback', $r['ok'] === false && str_contains((string)$r['error'], 'smtp'), (string)$r['error']);

// ============================================================
// 5) Antwortadresse (Reply-To)
// ============================================================
echo "\n=== 5) Reply-To ===\n";

unset($_ENV['MAIL_REPLY_TO'], $_ENV['GMAIL_REPLY_TO']);
mail_save_settings(['reply_to' => null, 'reply_to_all' => null], 'Tester');
check('Nothing set → no reply-to, from the server, for all mail', mail_reply_to() === '' && mail_reply_to_source() === 'server' && mail_reply_to_all());
$_ENV['GMAIL_REPLY_TO'] = 'old@example.org';
check('GMAIL_REPLY_TO still works', mail_reply_to() === 'old@example.org');
$_ENV['MAIL_REPLY_TO'] = ' new@example.org ';
check('MAIL_REPLY_TO beats GMAIL_REPLY_TO (trimmed)', mail_reply_to() === 'new@example.org');
mail_save_settings(['reply_to' => 'office@example.org'], 'Tester');
check('Settings beat the .env', mail_reply_to() === 'office@example.org' && mail_reply_to_source() === 'settings');
mail_save_settings(['reply_to' => ''], 'Tester');
check('Empty in the settings means none, the .env no longer applies', mail_reply_to() === '' && mail_reply_to_source() === 'settings');

mail_save_settings(['reply_to' => 'office@example.org'], 'Tester');
check('For all mail: hand-sent mail uses the reply-to too', mail_reply_to_for_sender('cantor@example.org') === 'office@example.org');
mail_save_settings(['reply_to_all' => false], 'Tester');
check('Not for all mail: hand-sent mail replies to the sender', !mail_reply_to_all() && mail_reply_to_for_sender(' cantor@example.org ') === 'cantor@example.org');
check('Sender without a valid address → reply-to', mail_reply_to_for_sender('?') === 'office@example.org');
unset($_ENV['MAIL_REPLY_TO'], $_ENV['GMAIL_REPLY_TO']);

// ============================================================
echo "\n=== RESULT: $pass passed, $fail failed ===\n";
exit($fail > 0 ? 1 : 0);
