<?php
/**
 * api/help.php: the user manual for the app itself (in-app help, search box, notes).
 *
 *   GET  ?action=page&slug=services/add     one article
 *       {slug, url, title, summary, audience, html, overviewHtml, toc, prev, next, note, stamp}
 *   GET  ?action=context&key=Settings/users the overview of the page that is the help for a screen.
 *       Without a page of its own the screen gets the page of its tab, then the page for
 *       &fallback=dialog:service (a dialog names its general page there), then the general page:
 *       {slug, url, title, overviewHtml, related (further pages that name the screen), note,
 *       church, matched (the key that was found), exact, stamp}
 *   GET  ?action=search-index               titles, summaries and headings of every page
 *       {pages, audiences (those of the reader), stamp}
 *   POST ?action=note          {slug, body, version?} write this church's note for a page (empty
 *                                           body removes it; version = the note the writer started from)
 *   POST ?action=note-preview  {body}       a note as it will look
 *   POST ?action=note-delete   {id}         remove a note whose page is gone
 *
 * note is {html, edited} or null: this church's own text for the page (edited, who and when,
 * only for administrators). The help for a screen carries the note of the page that is about
 * that screen, not the note of the general page it falls back to.
 * Signed-in people only. Notes are written by administrators, with the CSRF token of the
 * session. Errors are {error, message?}: 401 AUTH_REQUIRED, 403 FORBIDDEN or CSRF, 404 NOT_FOUND,
 * 400 UNKNOWN_ACTION or BAD_REQUEST, 409 CHANGED (someone else saved the note in between),
 * 422 TOO_LONG or NOT_SAVED, 500 NOT_SAVED, 503 UNAVAILABLE.
 * The texts and their rendering are in api/help-lib.php, live values in api/help-live.php,
 * notes in api/help-notes-lib.php.
 */

require_once __DIR__ . '/security-headers.php';
header('Content-Type: application/json; charset=utf-8');
require_once __DIR__ . '/app-session.php';
appSessionStart();
if (!isset($_SESSION['user'])) { http_response_code(401); die(json_encode(['error' => 'AUTH_REQUIRED', 'code' => 'AUTH_REQUIRED'])); }
$user = (array)$_SESSION['user'];
$permissions = (array)($user['permissions'] ?? []);
$isPost = ($_SERVER['REQUEST_METHOD'] ?? 'GET') === 'POST';
$csrfOk = true;
if ($isPost) {
    require_once __DIR__ . '/csrf-helper.php';
    $csrfOk = CsrfHelper::validateRequest(false);
}
session_write_close();

require_once __DIR__ . '/help-live.php';
require_once __DIR__ . '/help-notes-lib.php';

$pages = helpPages();
$live = helpLiveData();
$stamp = helpContentStamp($pages);
$audiences = helpAudiencesFor($permissions);
// A request value as text. Left out it is '', and ?slug[]=x is not text at all: null.
$param = fn(string $name): ?string => !isset($_GET[$name]) ? '' : (is_string($_GET[$name]) ? $_GET[$name] : null);
// A page with a byte that is not UTF-8 loses that character, not the whole answer.
$json = fn(array $answer): string => (string)json_encode($answer, JSON_INVALID_UTF8_SUBSTITUTE);
$brief = fn(?array $p) => $p ? ['slug' => $p['slug'], 'url' => helpUrl($p['slug']), 'title' => $p['title']] : null;
$fail = function (int $status, string $code, string $message = ''): void {
    http_response_code($status);
    die(json_encode(['error' => $code] + ($message !== '' ? ['message' => $message] : [])));
};
/* The note of a page for an answer: html, and who changed it when. null = none. Its change is
   part of the stamp, so help that is open somewhere shows an edited note the next time it asks. */
$noteOf = function (array $page) use (&$stamp, $permissions): ?array {
    $note = helpNoteFor(helpNotesDb(), $page);
    if (!helpNoteShows($note)) return null;
    $html = helpNoteHtml($note['body']);
    $stamp .= '-' . substr(md5($note['modifiedAt'] . $note['body']), 0, 6);
    // Who wrote it is for those who write notes, as on the manual page.
    return ['html' => $html, 'edited' => helpNoteMayEdit($permissions) ? helpNoteEdited($note) : ''];
};
$action = (string)$param('action');

if ($isPost) {
    if (!in_array($action, ['note', 'note-preview', 'note-delete'], true)) $fail(400, 'UNKNOWN_ACTION');
    if (!helpNoteMayEdit($permissions)) $fail(403, 'FORBIDDEN', 'Only administrators can write notes.');
    if (!$csrfOk) $fail(403, 'CSRF', 'Your session has changed. Reload the page and try again.');
    $input = json_decode((string)file_get_contents('php://input'), true);
    if (!is_array($input)) $fail(400, 'BAD_REQUEST');
    $body = is_string($input['body'] ?? null) ? $input['body'] : '';

    if ($action === 'note-preview') {
        if (mb_strlen($body) > HELP_NOTE_MAX_LENGTH) $fail(422, 'TOO_LONG', 'The note is too long. At most ' . HELP_NOTE_MAX_LENGTH . ' characters fit.');
        echo json_encode(['html' => helpNoteHtml($body)]);
        exit;
    }
    $db = helpNotesDb();
    if (!$db) $fail(503, 'UNAVAILABLE', 'Could not save.');
    if ($action === 'note-delete') {
        if (!is_int($input['id'] ?? null)) $fail(400, 'BAD_REQUEST');
        $ok = helpNoteDeleteWithoutPage($db, $pages, $input['id']);
        if (!$ok) $fail(404, 'NOT_FOUND');
        echo json_encode(['ok' => true]);
        exit;
    }
    $slug = is_string($input['slug'] ?? null) ? trim($input['slug'], '/') : null;
    if ($slug === null) $fail(400, 'BAD_REQUEST');
    $by = (string)($user['email'] ?? $user['Email'] ?? '');
    // version = what the note was when the form was opened; left out, the note is written as it comes.
    $from = is_string($input['version'] ?? null) ? $input['version'] : null;
    $saved = helpNoteSave($db, $pages, $slug, $body, $by, $from);
    if (!$saved['ok'] && !empty($saved['conflict'])) $fail(409, 'CHANGED', $saved['error']);
    if (!$saved['ok']) $fail(empty($saved['failed']) ? 422 : 500, 'NOT_SAVED', $saved['error']);
    $page = helpFindPage($pages, $slug);
    $note = helpNoteFor($db, $page);
    echo json_encode(['ok' => true, 'deleted' => !empty($saved['deleted']), 'version' => helpNoteVersion($note),
        'note' => $note ? ['html' => helpNoteHtml($note['body']), 'body' => $note['body'], 'edited' => helpNoteEdited($note)] : null]);
    exit;
}

switch ($action) {
    case 'page': {
        $slug = $param('slug');
        $page = $slug === null ? null : helpFindPage($pages, $slug);
        if (!$page) $fail(404, 'NOT_FOUND');
        $parts = helpSplitOverview(helpPageBody($page));
        $article = helpRenderLive($parts['article'], $live);
        $near = helpNeighbors($pages, $page['slug'], $audiences);
        $note = $noteOf($page);
        echo $json([
            'slug'         => $page['slug'],
            'url'          => helpUrl($page['slug']),
            'title'        => $page['title'],
            'summary'      => $page['summary'],
            'audience'     => $page['audience'],
            'html'         => $article['html'],
            'overviewHtml' => helpRenderLive($parts['overview'], $live)['html'],
            'toc'          => $article['toc'],
            'prev'         => $brief($near['prev']),
            'next'         => $brief($near['next']),
            'note'         => $note,
            'stamp'        => $stamp,
        ]);
        break;
    }
    case 'context': {
        $found = helpPageForContext($pages, (string)$param('key'), [(string)$param('fallback')]);
        if (!$found) $fail(404, 'NOT_FOUND');
        $page = $found['page'];
        // The general page stands in for a screen nobody wrote about: its note is not about that screen.
        $note = $found['exact'] || $found['matched'] !== HELP_CONTEXT_ANY ? $noteOf($page) : null;
        echo $json([
            'slug'         => $page['slug'],
            'url'          => helpUrl($page['slug']),
            'title'        => $page['title'],
            'overviewHtml' => helpRenderLive(helpSplitOverview(helpPageBody($page))['overview'], $live)['html'],
            'related'      => array_map($brief, helpRelatedPages($pages, (string)$param('key'), $page['slug'])),
            'note'         => $note,
            'church'       => ($live['church'])(),
            'matched'      => $found['matched'],
            'exact'        => $found['exact'],
            'stamp'        => $stamp,
        ]);
        break;
    }
    case 'search-index':
        echo $json(['pages' => helpSearchIndex($pages), 'audiences' => $audiences, 'stamp' => $stamp]);
        break;
    default:
        $fail(400, 'UNKNOWN_ACTION');
}
