<?php
/**
 * scripts/tests/test-help-endpoint.php
 * The user manual over HTTP: help/index.php and api/help.php served by PHP's built-in server.
 * Without a session the site redirects to the sign-in page with the address to come back to and
 * the API answers 401. With a session: pages, the "page not found" page, the topics filter and
 * its cookie, and the API's answers. A former address of a page leads to its current one, shown
 * with pages of the test's own (help/content has no former addresses). No database.
 *
 * Run: php scripts/tests/test-help-endpoint.php
 */

$failures = 0;
$passed = 0;

function check(string $name, $expected, $actual): void {
    global $failures, $passed;
    if ($expected === $actual) { $passed++; echo "  ok - $name\n"; }
    else { $failures++; echo "  FAIL - $name: expected " . var_export($expected, true) . ", got " . var_export($actual, true) . "\n"; }
}
function has(string $name, string $needle, string $haystack): void {
    check($name, true, strpos($haystack, $needle) !== false);
}

$root = realpath(__DIR__ . '/../..');
require_once "$root/api/help-lib.php";
$tmp = sys_get_temp_dir() . '/help-endpoint-test-' . getmypid();
@mkdir("$tmp/sessions", 0777, true);
file_put_contents("$tmp/.env", "APP_URL=http://localhost\nDB_NAME=help_endpoint_test\n");
/* A manual of its own, with a page that was renamed: what help/content does not have. */
$fixture = [
    'index.md' => "---\ntitle: User manual\nsummary: The test manual.\naudience: [staff, musician, admin]\n---\n\nThe home page.\n",
    'topics/index.md' => "---\ntitle: Topics\nsummary: The one section.\naudience: [staff, musician, admin]\norder: 10\n---\n\nThe section.\n",
    'topics/new-name.md' => "---\ntitle: A renamed page\nsummary: Once at another address.\naudience: [musician]\ncontexts: [*]\norder: 10\naliases: [topics/old-name]\n---\n\nThe page.\n",
];
foreach ($fixture as $file => $text) {
    @mkdir(dirname("$tmp/content/$file"), 0777, true);
    file_put_contents("$tmp/content/$file", $text);
}
/*
 * Stands in for sign-in: /__seed?rights=Services,Admin starts a session with these rights.
 * A request with the header X-Help-Content: fixture reads the manual above instead of
 * help/content (the router runs in the same request as the page it hands over to).
 */
file_put_contents("$tmp/router.php", '<?php
if (($_SERVER["HTTP_X_HELP_CONTENT"] ?? "") === "fixture") define("HELP_CONTENT_DIR", ' . var_export("$tmp/content", true) . ');
if (parse_url($_SERVER["REQUEST_URI"], PHP_URL_PATH) === "/__seed") {
    require ' . var_export("$root/api/app-session.php", true) . ';
    appSessionStart();
    $rights = array_fill_keys(array_filter(explode(",", (string)($_GET["rights"] ?? ""))), true);
    $_SESSION["user"] = ["id" => 1, "email" => "reader@example.test", "permissions" => $rights];
    $_SESSION["csrf_token"] = "token-of-this-session";
    echo "seeded";
    return true;
}
return false;
');

// A free port, then the server.
$probe = stream_socket_server('tcp://127.0.0.1:0');
$port = (int)substr(strrchr(stream_socket_get_name($probe, false), ':'), 1);
fclose($probe);
$server = proc_open(
    [PHP_BINARY, '-d', "session.save_path=$tmp/sessions", '-d', 'display_errors=1', '-S', "127.0.0.1:$port", '-t', $root, "$tmp/router.php"],
    [0 => ['file', '/dev/null', 'r'], 1 => ['file', "$tmp/server.log", 'a'], 2 => ['file', "$tmp/server.log", 'a']],
    $pipes, $root, ['APP_SECRETS_PATH' => "$tmp/.env", 'PATH' => getenv('PATH') ?: '/usr/bin:/bin']
);
$base = "http://127.0.0.1:$port";

/** GET without following redirects. @return array{status:int, headers:string[], body:string} */
$get = function (string $path, string $cookie = '', string $agent = '', string $extra = '') use (&$base): array {
    $context = stream_context_create(['http' => [
        'ignore_errors' => true, 'follow_location' => 0, 'timeout' => 10,
        'header' => ($cookie !== '' ? "Cookie: $cookie\r\n" : '') . ($agent !== '' ? "User-Agent: $agent\r\n" : '') . $extra,
    ]]);
    $body = @file_get_contents($base . $path, false, $context);
    $headers = $http_response_header ?? [];
    preg_match('~^HTTP/\S+ (\d+)~', $headers[0] ?? '', $m);
    return ['status' => (int)($m[1] ?? 0), 'headers' => $headers, 'body' => (string)$body];
};
/** POST JSON. @return array{status:int, body:string} */
$post = function (string $path, array $payload, string $cookie, ?string $token) use ($base): array {
    $context = stream_context_create(['http' => [
        'method' => 'POST', 'ignore_errors' => true, 'follow_location' => 0, 'timeout' => 10,
        'header' => "Cookie: $cookie\r\nContent-Type: application/json\r\n" . ($token !== null ? "X-CSRF-Token: $token\r\n" : ''),
        'content' => json_encode($payload),
    ]]);
    $body = @file_get_contents($base . $path, false, $context);
    preg_match('~^HTTP/\S+ (\d+)~', ($http_response_header ?? [''])[0], $m);
    return ['status' => (int)($m[1] ?? 0), 'body' => (string)$body];
};
$code = fn(array $r) => [$r['status'], json_decode($r['body'], true)['error'] ?? null];
$header = function (array $response, string $name): ?string {
    foreach ($response['headers'] as $h) {
        if (stripos($h, "$name:") === 0) return trim(substr($h, strlen($name) + 1));
    }
    return null;
};
$up = false;
for ($i = 0; $i < 50 && !$up; $i++) { usleep(100000); $up = $get('/__seed')['body'] === 'seeded'; }

if (!$up) {
    $failures++;
    echo "  FAIL - the test server did not start: " . trim((string)@file_get_contents("$tmp/server.log")) . "\n";
} else {
    // ── Without a session ──
    require_once "$root/api/app-session.php";
    $sessionCookies = fn(array $response): array => array_values(array_filter($response['headers'],
        fn($h) => stripos($h, 'Set-Cookie: ' . appSessionName() . '=') === 0));
    $r = $get('/help/');
    check('home without a session: redirect', [302, '/?next=%2Fhelp%2F'], [$r['status'], $header($r, 'Location')]);
    check('home without a session: no page is sent', '', $r['body']);
    /* A link from another site under SameSite=Strict arrives like this: a new session cookie would sign the reader out. */
    check('without a session cookie no session is started', [], $sessionCookies($r));
    $r = $get('/help/?p=getting-started/sign-in');
    check('an article without a session: redirect that names the article',
        [302, '/?next=%2Fhelp%2F%3Fp%3Dgetting-started%2Fsign-in'], [$r['status'], $header($r, 'Location')]);
    check('an article without a session cookie: no session is started', [], $sessionCookies($r));
    $r = $get('/help/?p=getting-started/sign-in', appSessionName() . '=nosuchsession0123456789');
    check('a session cookie of no signed-in session: the same redirect',
        [302, '/?next=%2Fhelp%2F%3Fp%3Dgetting-started%2Fsign-in'], [$r['status'], $header($r, 'Location')]);
    $r = $get('/help/?p=../../api/db');
    check('something that is not a page name: back to the manual home, not to that', [302, '/?next=%2Fhelp%2F'], [$r['status'], $header($r, 'Location')]);
    $r = $get('/help/?p[]=x');
    check('a page name that is not text: redirect, no warning', [302, '/?next=%2Fhelp%2F', ''], [$r['status'], $header($r, 'Location'), $r['body']]);
    $r = $get('/help/?screen=mobile:dashboard');
    check('a link by screen without a session: sign-in first, then the page for that screen',
        [302, '/?next=' . rawurlencode(helpUrl(helpPageForContext(helpLoadPages()['pages'], 'mobile:dashboard')['page']['slug']))], [$r['status'], $header($r, 'Location')]);
    foreach (['action=page&slug=', 'action=context&key=Services', 'action=search-index', ''] as $query) {
        $r = $get("/api/help.php?$query");
        check('API without a session: ' . ($query ?: '(no action)'), [401, '{"error":"AUTH_REQUIRED","code":"AUTH_REQUIRED"}'], [$r['status'], $r['body']]);
    }

    // ── A phone on the way to the manual: the app's address sends it on to the phone app ──
    $phone = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1';
    $r = $get('/?next=' . rawurlencode('/help/?p=getting-started/sign-in'), '', $phone);
    check('a phone signing in for a manual page: the page travels to the phone app',
        [302, '/mobile/?next=%2Fhelp%2F%3Fp%3Dgetting-started%2Fsign-in'], [$r['status'], $header($r, 'Location')]);
    check('a phone without a page to return to', [302, '/mobile/'], [($r = $get('/', '', $phone))['status'], $header($r, 'Location')]);
    check('a phone with next that is not text', [302, '/mobile/'], [($r = $get('/?next[]=x', '', $phone))['status'], $header($r, 'Location')]);

    // ── With a session ──
    $signIn = function (string $rights) use ($get, $header): string {
        return explode(';', (string)$header($get("/__seed?rights=$rights"), 'Set-Cookie'))[0];
    };
    $musician = $signIn('Dashboard');
    $staff = $signIn('Services,Admin');

    $r = $get('/help/', $musician);
    check('home', 200, $r['status']);
    has('home: the start list', 'id="start-here"', $r['body']);
    has('home: is not stored by browsers or the service worker', 'no-store', (string)$header($r, 'Cache-Control'));
    has('home: a musician is told whose topics are shown', 'Showing topics for musicians.', $r['body']);
    has('home: staff are told so too', 'Showing topics for musicians, staff and administrators.', $get('/help/', $staff)['body']);

    $r = $get('/help/?p=getting-started/sign-in', $musician);
    check('an article', 200, $r['status']);
    has('an article: its title', '<h1>Sign in and reset your password</h1>', $r['body']);
    has('an article: button names are filled in', '<strong class="help-ui">Send Reset Link</strong>', $r['body']);
    check('an article: no short code is left on the page', false, strpos($r['body'], '{{') !== false);
    has('an article: links use the address form that needs no rewrite', 'href="/help/?p=getting-started/find-your-way"', $r['body']);
    has('an article: the other choice of the filter keeps the page', 'href="/help/?p=getting-started/sign-in&amp;all=1"', $r['body']);

    $r = $get('/help/?p=getting-started/sign-in&all=1', $musician);
    has('?all=1 is remembered in a cookie', 'help_all=1', implode("\n", $r['headers']));
    has('?all=1 shows every topic', 'Showing every topic.', $r['body']);
    has('the cookie alone shows every topic', 'Showing every topic.', $get('/help/', "$musician; help_all=1")['body']);

    $r = $get('/help/?p=getting-started/nothing-here', $musician);
    check('a page that does not exist', 404, $r['status']);
    has('a page that does not exist: says so and lists the sections', 'This page does not exist', $r['body']);
    check('a page name that is not one', 404, $get('/help/?p=../../api/db', $musician)['status']);

    $r = $get('/api/help.php?action=page&slug=getting-started/sign-in', $musician);
    $page = json_decode($r['body'], true) ?: [];
    check('API page', [200, '/help/?p=getting-started/sign-in', 'getting-started', 'getting-started/find-your-way'],
        [$r['status'], $page['url'] ?? null, $page['prev']['slug'] ?? null, $page['next']['slug'] ?? null]);
    check('API page: html, overview and contents', true, !empty($page['html']) && !empty($page['overviewHtml']) && !empty($page['toc']));
    check('API page: button names are filled in, in the text and in the overview', [true, true, false],
        [strpos($page['html'], '<strong class="help-ui">Sign In</strong>') !== false,
         strpos($page['overviewHtml'], '<strong class="help-ui">Forgot password?</strong>') !== false,
         strpos($page['html'] . $page['overviewHtml'], '{{') !== false]);
    $r = $get('/api/help.php?action=page&slug=nope/nope', $musician);
    check('API page that does not exist', [404, '{"error":"NOT_FOUND"}'], [$r['status'], $r['body']]);
    check('API page name that is not text', 404, $get('/api/help.php?action=page&slug[]=x', $musician)['status']);

    $context = json_decode($get('/api/help.php?action=context&key=No-Such-Tab/no-such-view', $musician)['body'], true) ?: [];
    check('API help for a screen without its own page: the general page, marked as such', ['*', false], [$context['matched'] ?? null, $context['exact'] ?? null]);
    check('API help for a screen: an overview', true, !empty($context['overviewHtml']) && !empty($context['url']));
    check('API help for a screen: button names in the overview are filled in', [true, false],
        [strpos($context['overviewHtml'] ?? '', '<strong class="help-ui">Help</strong>') !== false, strpos($context['overviewHtml'] ?? '', '{{') !== false]);
    check('API help for a screen: a list of further pages (none name this one)', [], $context['related'] ?? null);
    $context = json_decode($get('/api/help.php?action=context&key=Dashboard', $musician)['body'], true) ?: [];
    check('API help for a screen: the pages that name it as related (use-this-manual among them)', true,
        in_array('getting-started/use-this-manual', array_column($context['related'] ?? [], 'slug'), true));

    $general = helpPageForContext(helpLoadPages()['pages'], '*')['page']['slug'];
    $r = $get('/help/?screen=mobile:dashboard', $musician);
    check('a link by screen leads to the address of its page', [302, helpUrl(helpPageForContext(helpLoadPages()['pages'], 'mobile:dashboard')['page']['slug'])], [$r['status'], $header($r, 'Location')]);
    $phonePage = '/help/?p=getting-started/use-the-phone-app';
    check('the phone app\'s "?" on the Dashboard leads to the page about the phone app', [302, $phonePage], [($r = $get('/help/?screen=mobile:dashboard', $musician))['status'], $header($r, 'Location')]);
    foreach (['mobile:availability', 'mobile:no-such-screen'] as $screen) {   // screens of the phone app that have no page (services/absences have one since 2026-10-18)
        $r = $get('/help/?screen=' . rawurlencode($screen), $musician);
        check("a phone screen without a page of its own ($screen) leads to the page about the phone app, not the general one", [302, $phonePage], [$r['status'], $header($r, 'Location')]);
    }
    $r = $get('/help/?screen=mobile:availability');
    check('without a session the page about the phone app is kept through sign-in', [302, '/?next=' . rawurlencode($phonePage)], [$r['status'], $header($r, 'Location')]);
    $phone = json_decode($get('/api/help.php?action=context&key=mobile:availability', $musician)['body'], true) ?: [];
    check('API help for a phone screen without its own page: the page about the phone app, not exact', ['getting-started/use-the-phone-app', 'mobile:dashboard', false],
        [$phone['slug'] ?? null, $phone['matched'] ?? null, $phone['exact'] ?? null]);
    $r = $get('/help/?screen=no-such-screen-anywhere', $musician);
    check('a screen nobody wrote about leads to the general page', [302, helpUrl($general)], [$r['status'], $header($r, 'Location')]);
    check('a screen that is not text is ignored', 200, $get('/help/?screen[]=x', $musician)['status']);
    $dialog = json_decode($get('/api/help.php?action=context&key=dialog:my-own-layout&fallback=dialog:service', $musician)['body'], true) ?: [];
    check('API help for a dialog without a page: an answer, marked as general', [true, false], [!empty($dialog['overviewHtml']), $dialog['exact'] ?? null]);
    check('API a fallback that is not text', 200, $get('/api/help.php?action=context&key=dialog:x&fallback[]=y', $musician)['status']);

    $search = json_decode($get('/api/help.php?action=search-index', $musician)['body'], true) ?: [];
    check('API search index: the reader\'s audiences', ['musician'], $search['audiences'] ?? null);
    check('API search index: every page, also those for others', true, count($search['pages'] ?? []) >= 5);
    check('API search index for staff', ['musician', 'staff', 'admin'], (json_decode($get('/api/help.php?action=search-index', $staff)['body'], true) ?: [])['audiences'] ?? null);

    // ── Notes of the church: administrators only, with the token of the session ──
    $token = 'token-of-this-session';
    $note = ['slug' => 'getting-started/sign-in', 'body' => 'Our note.'];
    check('a note from someone who is not an administrator', [403, 'FORBIDDEN'], $code($post('/api/help.php?action=note', $note, $musician, $token)));
    check('nor a preview', [403, 'FORBIDDEN'], $code($post('/api/help.php?action=note-preview', $note, $musician, $token)));
    check('nor deleting one', [403, 'FORBIDDEN'], $code($post('/api/help.php?action=note-delete', ['id' => 1], $musician, $token)));
    check('an administrator without the token of the session', [403, 'CSRF'], $code($post('/api/help.php?action=note', $note, $staff, null)));
    check('an administrator with a wrong token', [403, 'CSRF'], $code($post('/api/help.php?action=note', $note, $staff, 'something-else')));
    check('without a session at all', [401, 'AUTH_REQUIRED'], $code($post('/api/help.php?action=note', $note, '', $token)));
    check('a POST to something that is not a note action', [400, 'UNKNOWN_ACTION'], $code($post('/api/help.php?action=page', $note, $staff, $token)));
    $r = $post('/api/help.php?action=note-preview', ['body' => "**Bring** your <b>own</b> folder.\n\n<script>alert(1)</script>"], $staff, $token);
    $html = json_decode($r['body'], true)['html'] ?? '';
    check('a preview for an administrator', [200, true], [$r['status'], strpos($html, '<strong>Bring</strong>') !== false]);
    check('a preview shows raw HTML as text', false, strpos($html, '<script') !== false || strpos($html, '<b>own') !== false);
    check('a preview of a note that is too long', [422, 'TOO_LONG'], $code($post('/api/help.php?action=note-preview', ['body' => str_repeat('x', 5000)], $staff, $token)));
    check('saving without a database answers plainly and does not fail hard', [503, 'UNAVAILABLE'], $code($post('/api/help.php?action=note', $note, $staff, $token)));
    has('an administrator gets the button to add a note', 'help-note-edit', $get('/help/?p=getting-started/sign-in', $staff)['body']);
    check('nobody else does', false, strpos($get('/help/?p=getting-started/sign-in', $musician)['body'], 'help-note-edit') !== false);
    check('the list of notes without a page is not for others: the page is simply not found', 404, $get('/help/?notes=1&p=nope', $musician)['status']);
    has('administrators get that list (empty without a database)', 'Notes without a page', $get('/help/?notes=1', $staff)['body']);

    $r = $get('/api/help.php?action=nonsense', $musician);
    check('API unknown action', [400, '{"error":"UNKNOWN_ACTION"}'], [$r['status'], $r['body']]);

    // ── A page that was renamed (the test's own manual) ──
    $fixtureHeader = "X-Help-Content: fixture\r\n";
    $r = $get('/help/?p=topics/new-name', $musician, '', $fixtureHeader);
    check('the test manual is the one read', [200, true], [$r['status'], strpos($r['body'], '<h1>A renamed page</h1>') !== false]);
    $r = $get('/help/?p=topics/old-name', $musician, '', $fixtureHeader);
    check('a former address: moved for good, to the current one', [301, '/help/?p=topics/new-name'], [$r['status'], $header($r, 'Location')]);
    $r = $get('/api/help.php?action=page&slug=topics/old-name', $musician, '', $fixtureHeader);
    $page = json_decode($r['body'], true) ?: [];
    check('API page by a former address: the current page', [200, 'topics/new-name', '/help/?p=topics/new-name'],
        [$r['status'], $page['slug'] ?? null, $page['url'] ?? null]);
    check('without the test manual the former address is no page', 404, $get('/help/?p=topics/old-name', $musician)['status']);
}

proc_terminate($server);
proc_close($server);

/*
 * A screen with a page of its own. The manual has none yet for the dialogs in general, so the
 * real pages cannot show that the fallback of a dialog finds the right one. A copy of the manual
 * with one page more can: api/ and help/ are all that the address needs.
 */
$copy = function (string $from, string $to) use (&$copy): void {
    @mkdir($to, 0777, true);
    foreach (scandir($from) as $name) {
        if ($name === '.' || $name === '..') continue;
        is_dir("$from/$name") ? $copy("$from/$name", "$to/$name") : copy("$from/$name", "$to/$name");
    }
};
$site = "$tmp/site";
$copy("$root/api", "$site/api");
$copy("$root/help", "$site/help");
file_put_contents("$site/help/content/getting-started/zz-fixture.md",
    "---\ntitle: A page for service dialogs\nsummary: Only in this test.\naudience: [staff, musician]\norder: 99\ncontexts: [dialog:service]\n---\n\nThe overview of the fixture.\n");
// The session of the copy is its own (the app names it after its folder): sign-in through the copy.
file_put_contents("$tmp/router-site.php", str_replace(var_export("$root/api/app-session.php", true), var_export("$site/api/app-session.php", true), (string)file_get_contents("$tmp/router.php")));
$probe = stream_socket_server('tcp://127.0.0.1:0');
$port = (int)substr(strrchr(stream_socket_get_name($probe, false), ':'), 1);
fclose($probe);
$server = proc_open(
    [PHP_BINARY, '-d', "session.save_path=$tmp/sessions", '-d', 'display_errors=1', '-S', "127.0.0.1:$port", '-t', $site, "$tmp/router-site.php"],
    [0 => ['file', '/dev/null', 'r'], 1 => ['file', "$tmp/server.log", 'a'], 2 => ['file', "$tmp/server.log", 'a']],
    $pipes, $site, ['APP_SECRETS_PATH' => "$tmp/.env", 'PATH' => getenv('PATH') ?: '/usr/bin:/bin']
);
$base = "http://127.0.0.1:$port";
$up = false;
for ($i = 0; $i < 50 && !$up; $i++) { usleep(100000); $up = $get('/__seed')['body'] === 'seeded'; }
if (!$up) {
    $failures++;
    echo "  FAIL - the second test server did not start: " . trim((string)@file_get_contents("$tmp/server.log")) . "\n";
} else {
    $reader = explode(';', (string)$header($get('/__seed?rights=Dashboard'), 'Set-Cookie'))[0];
    $fixturePage = '/help/?p=getting-started/zz-fixture';
    $r = $get('/help/?screen=dialog:service', $reader);
    check('a link by screen leads to the page that names the screen', [302, $fixturePage], [$r['status'], $header($r, 'Location')]);
    $r = $get('/help/?screen=dialog:archive', $reader);
    check('another screen does not get that page', true, $r['status'] === 302 && $header($r, 'Location') !== $fixturePage);
    $dialog = json_decode($get('/api/help.php?action=context&key=dialog:my-own-layout&fallback=dialog:service', $reader)['body'], true) ?: [];
    check('a dialog without a page of its own gets the page for its kind of dialog',
        ['getting-started/zz-fixture', 'dialog:service', false, true],
        [$dialog['slug'] ?? null, $dialog['matched'] ?? null, $dialog['exact'] ?? null, strpos($dialog['overviewHtml'] ?? '', 'The overview of the fixture.') !== false]);
    $dialog = json_decode($get('/api/help.php?action=context&key=dialog:my-own-layout', $reader)['body'], true) ?: [];
    check('without the fallback it gets the general page', '*', $dialog['matched'] ?? null);
    $dialog = json_decode($get('/api/help.php?action=context&key=dialog:service', $reader)['body'], true) ?: [];
    check('the page for a kind of dialog, asked for by its own key', ['dialog:service', true], [$dialog['matched'] ?? null, $dialog['exact'] ?? null]);
}
proc_terminate($server);
proc_close($server);
$remove = function (string $dir) use (&$remove): void {
    foreach (scandir($dir) as $name) {
        if ($name === '.' || $name === '..') continue;
        is_dir("$dir/$name") && !is_link("$dir/$name") ? $remove("$dir/$name") : unlink("$dir/$name");
    }
    rmdir($dir);
};
$remove($site);
array_map('unlink', glob("$tmp/sessions/*") ?: []);
@rmdir("$tmp/sessions");
array_map('unlink', glob("$tmp/{.env,router.php,router-site.php,server.log}", GLOB_BRACE) ?: []);
foreach (array_reverse(array_keys($fixture)) as $file) @unlink("$tmp/content/$file");
@rmdir("$tmp/content/topics");
@rmdir("$tmp/content");
@rmdir($tmp);

echo "\n$passed passed, $failures failed\n";
exit($failures ? 1 : 0);
