<?php
/**
 * help/index.php: the user manual as a website.
 *
 *   /help/                    home: search, "Start here", the sections
 *   /help/?p=services         a section page
 *   /help/?p=services/add     an article
 *
 * The texts are the Markdown files in help/content/, rendered by api/help-lib.php, the same
 * code the in-app help uses. The page is named in ?p=… so that no rewrite rule is needed.
 *
 * Signed-in people only: without a session the reader is sent to the sign-in page and comes
 * back to the same article afterwards (/?next=…, see src/core/help-return.js).
 */

require_once __DIR__ . '/../api/security-headers.php';   // no-store: the page depends on who reads it
require_once __DIR__ . '/../api/app-session.php';
require_once __DIR__ . '/../api/help-live.php';
require_once __DIR__ . '/../api/help-notes-lib.php';

$slug = is_string($_GET['p'] ?? null) ? trim($_GET['p'], '/') : '';

/*
 * /help/?screen=mobile:dashboard: the page that is the help for a screen, for places that can
 * only link (the phone app). Answered with a redirect to the page's own address. A screen of the
 * phone app without a page of its own leads to the page about the phone app (helpPageForContext()).
 */
$screen = is_string($_GET['screen'] ?? null) ? $_GET['screen'] : '';
if ($screen !== '') {
    $found = helpPageForContext(helpPages(), $screen);
    $slug = $found ? $found['page']['slug'] : '';
}

/*
 * No session cookie came along: not signed in, or a link from an email, a chat or a PDF under
 * SAME_SITE_COOKIE=Strict, where the browser leaves the cookie out of a navigation from another
 * site. Starting a session would then send a new cookie that replaces the login one. So go to
 * the sign-in page without one: the app checks the session from its own page, where the cookie
 * is sent, and comes back here (src/core/help-return.js).
 */
$back = helpIsSlug($slug) ? helpUrl($slug) : helpUrl('');
if (!isset($_COOKIE[appSessionName()]) || !appSessionStart() || !isset($_SESSION['user'])) {
    header('Location: /?next=' . rawurlencode($back), true, 302);
    exit;
}
$permissions = (array)($_SESSION['user']['permissions'] ?? []);
// Administrators write this church's notes on the pages. Their requests carry the session's token.
$canEditNotes = helpNoteMayEdit($permissions);
$csrfToken = '';
if ($canEditNotes) {
    require_once __DIR__ . '/../api/csrf-helper.php';
    $csrfToken = CsrfHelper::ensureToken();
}
session_write_close();

if ($screen !== '') {
    header('Location: ' . helpUrl($slug), true, 302);
    exit;
}

require __DIR__ . '/../api/app-brand.php';

/*
 * "My topics" or everything. The choice is kept in a cookie so it survives navigation.
 * It only filters lists; a page opened by its address is always shown.
 */
if (is_string($_GET['all'] ?? null)) {
    $showAll = $_GET['all'] === '1';
    setcookie('help_all', $showAll ? '1' : '0', ['expires' => time() + 31536000, 'path' => '/help/', 'samesite' => 'Lax']);
} else {
    $showAll = ($_COOKIE['help_all'] ?? '0') === '1';
}
$myAudiences = helpAudiencesFor($permissions);
$audiences = $showAll ? null : $myAudiences;

$pages = helpPages();
$page = helpFindPage($pages, $slug);
// /help/?notes=1: for administrators, the notes whose page is gone.
$lostNotesView = $canEditNotes && isset($_GET['notes']);
if ($page && $page['slug'] !== $slug) {          // a former address: go to the current one
    header('Location: ' . helpUrl($page['slug']), true, 301);
    exit;
}
if (!$page && !$lostNotesView) http_response_code(404);

$sections = helpSections($pages, $audiences);
// Cache key of the files the page loads. help/ is not part of the app version (version.php).
$assetStamp = substr(md5((string)max((int)@filemtime(__DIR__ . '/assets/help.css'), (int)@filemtime(__DIR__ . '/assets/help.js'),
    (int)@filemtime(__DIR__ . '/../styles/theme.css'))), 0, 8);

$e = fn(string $s): string => htmlspecialchars($s, ENT_QUOTES);
// "Show everything" / "Show my topics only": the same page with the other choice.
$filterUrl = fn(bool $all): string => helpUrl($page['slug'] ?? '') . ($page && $page['slug'] !== '' ? '&' : '?') . 'all=' . ($all ? '1' : '0');
$audienceLabel = ['staff' => 'Staff', 'musician' => 'Musicians', 'admin' => 'Administrators', 'director' => 'Music director'];
$forLine = fn(array $p): string => implode(', ', array_map(fn($a) => $audienceLabel[$a] ?? $a, $p['audience']));
// "musicians", "musicians and staff", "musicians, staff and administrators"
$mineList = array_map(fn($a) => strtolower($audienceLabel[$a]), $myAudiences);
$mine = count($mineList) > 1 ? implode(', ', array_slice($mineList, 0, -1)) . ' and ' . end($mineList) : (string)reset($mineList);

$isHome = $page && $page['slug'] === '';
$article = null;
$near = ['prev' => null, 'next' => null];
if ($page) {
    $parts = helpSplitOverview(helpPageBody($page));
    $article = helpRenderLive($parts['article']);
    $near = helpNeighbors($pages, $page['slug'], $audiences);
}
$church = html_entity_decode($APP_NAME, ENT_QUOTES);
$note = $page && !$lostNotesView ? helpNoteFor(helpNotesDb(), $page) : null;
$lostNotes = [];
if ($canEditNotes && helpNotesDb()) {
    try { $lostNotes = helpNotesWithoutPage(helpNotesDb(), $pages); } catch (\Throwable $err) { error_log('[help] ' . $err->getMessage()); }   // not $e: that is the escaper
}
/* The note of this church for the page, above its text. Administrators also get the button to
   write one; the form itself is built by help.js from the data next to it. */
$noteBox = function () use ($note, $page, $church, $canEditNotes, $e): string {
    $shows = helpNoteShows($note);   // a note can be text that prints nothing: then there is no box, only the editor
    if (!$shows && !$canEditNotes) return '';
    $out = '<section class="help-church-note' . ($shows ? '' : ' is-empty') . '" id="help-church-note" aria-label="' . $e("Notes for $church") . '">';
    if ($shows) {
        $out .= '<h2 class="help-church-note-title">' . $e("Notes for $church") . '</h2>'
              . '<div class="help-church-note-body">' . helpNoteHtml($note['body']) . '</div>';
        $edited = helpNoteEdited($note);
        if ($canEditNotes && $edited !== '') $out .= '<p class="help-church-note-edited">Last edited ' . $e($edited) . '</p>';
    }
    if ($canEditNotes) {
        $out .= '<p class="help-church-note-actions"><button type="button" class="help-note-edit">' . ($note ? 'Edit note' : $e("Add a note for $church")) . '</button></p>'
              . '<script type="application/json" id="help-note-data">'
              . json_encode(['slug' => $page['slug'], 'body' => $note['body'] ?? '', 'version' => helpNoteVersion($note), 'church' => $church, 'max' => HELP_NOTE_MAX_LENGTH],
                    JSON_HEX_TAG | JSON_HEX_AMP | JSON_HEX_APOS | JSON_HEX_QUOT)
              . '</script>';
    }
    return $out . '</section>';
};
$sectionPage = $page && $page['section'] !== '' && !$page['isIndex'] ? ($pages[$page['section']] ?? null) : null;
$outsideFilter = $page && !$isHome && !helpIsFor($page, $audiences);
$docTitle = ($lostNotesView ? 'Notes without a page · User manual'
    : ($page ? ($isHome ? 'User manual' : $page['title'] . ' · User manual') : 'Page not found · User manual')) . ' · ' . $church;

header('Content-Type: text/html; charset=UTF-8');
?>
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta name="theme-color" content="<?= $APP_BRAND_HEX ?>">
  <meta name="robots" content="noindex">
<?php if ($csrfToken !== ''): ?>
  <meta name="csrf-token" content="<?= $e($csrfToken) ?>">
<?php endif; ?>
  <title><?= $e($docTitle) ?></title>
  <link rel="icon" href="data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 100'><text y='.9em' font-size='90'>⛪</text></svg>">
  <script>document.documentElement.className = 'js';</script>
  <link rel="stylesheet" href="/styles/theme.css?v=<?= $assetStamp ?>">
<?php if ($APP_BRAND_CSS): ?>
  <style id="brand-color"><?= $APP_BRAND_CSS ?></style>
<?php endif; ?>
  <link rel="stylesheet" href="/help/assets/help.css?v=<?= $assetStamp ?>">
</head>
<body class="help<?= $APP_LOGO_PLAIN ? ' logo-plain' : '' ?>">
<a class="help-skip" href="#help-main">Skip to the text</a>

<header class="help-masthead">
  <a class="help-brand" href="/help/">
    <span class="help-logo"><img src="<?= $APP_LOGO ?>" alt=""></span>
    <span class="help-brand-text"><span class="help-church"><?= $APP_NAME ?></span><span class="help-manual">User manual</span></span>
  </a>
  <div class="help-search" id="help-search" data-all="<?= $showAll ? '1' : '0' ?>">
    <label class="help-visually-hidden" for="help-search-input">Search the manual</label>
    <input type="search" id="help-search-input" placeholder="Search the manual" autocomplete="off"
           role="combobox" aria-expanded="false" aria-controls="help-search-results" aria-autocomplete="list">
    <div class="help-search-results" id="help-search-results" role="listbox" hidden></div>
  </div>
  <a class="help-back" id="help-back" href="/">Back to the app</a>
</header>

<div class="help-layout">
  <nav class="help-sidebar" aria-label="Sections">
    <button type="button" class="help-disclosure" aria-expanded="false" aria-controls="help-topics">Topics</button>
    <div class="help-disclosure-body" id="help-topics">
      <ul class="help-sections">
<?php foreach ($sections as $section):
        $here = $page && $page['section'] === $section['index']['slug']; ?>
        <li class="<?= $here ? 'is-here' : '' ?>">
          <a href="<?= $e(helpUrl($section['index']['slug'])) ?>"<?= $page && $page['slug'] === $section['index']['slug'] ? ' aria-current="page"' : '' ?>><?= $e($section['index']['title']) ?></a>
<?php if ($here && $section['pages']): ?>
          <ul>
<?php foreach ($section['pages'] as $p): ?>
            <li><a href="<?= $e(helpUrl($p['slug'])) ?>"<?= $page['slug'] === $p['slug'] ? ' aria-current="page"' : '' ?>><?= $e($p['title']) ?></a></li>
<?php endforeach; ?>
          </ul>
<?php endif; ?>
        </li>
<?php endforeach; ?>
      </ul>
      <p class="help-filter">
<?php if ($showAll): ?>
        Showing every topic. <a href="<?= $e($filterUrl(false)) ?>">Show my topics only</a>
<?php else: ?>
        Showing topics for <?= $e($mine) ?>. <a href="<?= $e($filterUrl(true)) ?>">Show everything</a>
<?php endif; ?>
      </p>
<?php if ($lostNotes): ?>
      <p class="help-filter"><a href="/help/?notes=1"><?= count($lostNotes) === 1 ? '1 note without a page' : count($lostNotes) . ' notes without a page' ?></a></p>
<?php endif; ?>
    </div>
  </nav>

  <main class="help-main" id="help-main">
<?php if ($lostNotesView): ?>
    <nav class="help-breadcrumb" aria-label="You are here"><a href="/help/">User manual</a></nav>
    <h1>Notes without a page</h1>
    <p class="help-summary">Notes of <?= $e($church) ?> that no page shows: their page was removed from the manual, or it became part of a page that has a note of its own. They are not shown anywhere else. Copy what you still need into the note of another page, then delete them here.</p>
<?php if (!$lostNotes): ?>
    <p>There are none. Every note belongs to a page.</p>
<?php endif; ?>
<?php foreach ($lostNotes as $lost): ?>
    <section class="help-church-note help-lost-note" data-note-id="<?= (int)$lost['id'] ?>">
      <h2 class="help-church-note-title">Was on: <?= $e($lost['slug'] !== '' ? $lost['slug'] : '(manual home)') ?></h2>
<?php if ($lost['page'] !== null && isset($pages[$lost['page']])): ?>
      <p class="help-church-note-edited">That address now leads to <a href="<?= $e(helpUrl($lost['page'])) ?>"><?= $e($pages[$lost['page']]['title'] ?: 'User manual') ?></a>, which shows another note.</p>
<?php endif; ?>
      <div class="help-church-note-body"><?= helpNoteHtml($lost['body']) ?></div>
<?php if (helpNoteEdited($lost) !== ''): ?>
      <p class="help-church-note-edited">Last edited <?= $e(helpNoteEdited($lost)) ?></p>
<?php endif; ?>
      <p class="help-church-note-actions"><button type="button" class="help-lost-note-delete">Delete this note</button></p>
    </section>
<?php endforeach; ?>

<?php elseif (!$page): ?>
    <h1>This page does not exist</h1>
    <p class="help-summary">The address may be mistyped, or the page was removed. Search above, or pick a section.</p>
    <ul class="help-index">
<?php foreach ($sections as $section): ?>
      <li><a href="<?= $e(helpUrl($section['index']['slug'])) ?>"><?= $e($section['index']['title']) ?></a><span><?= $e($section['index']['summary']) ?></span></li>
<?php endforeach; ?>
    </ul>

<?php elseif ($isHome):
    $start = helpStartPages($pages, $audiences); ?>
    <h1>User manual</h1>
    <?= $noteBox() ?>
    <div class="help-article"><?= $article['html'] ?></div>
<?php if ($start): ?>
    <h2 id="start-here">Start here</h2>
    <ul class="help-index">
<?php foreach ($start as $p): ?>
      <li><a href="<?= $e(helpUrl($p['slug'])) ?>"><?= $e($p['title']) ?></a><span><?= $e($p['summary']) ?></span></li>
<?php endforeach; ?>
    </ul>
<?php endif; ?>
    <h2 id="sections">Sections</h2>
<?php if ($sections): ?>
    <ul class="help-index">
<?php foreach ($sections as $section): ?>
      <li><a href="<?= $e(helpUrl($section['index']['slug'])) ?>"><?= $e($section['index']['title']) ?></a><span><?= $e($section['index']['summary']) ?></span></li>
<?php endforeach; ?>
    </ul>
<?php else: ?>
    <p>There are no topics for you yet. <a href="<?= $e($filterUrl(true)) ?>">Show everything</a></p>
<?php endif; ?>

<?php else: ?>
    <nav class="help-breadcrumb" aria-label="You are here">
      <a href="/help/">User manual</a>
<?php if ($sectionPage): ?>
      <span aria-hidden="true">›</span> <a href="<?= $e(helpUrl($sectionPage['slug'])) ?>"><?= $e($sectionPage['title']) ?></a>
<?php endif; ?>
    </nav>
    <h1><?= $e($page['title']) ?></h1>
    <p class="help-summary"><?= $e($page['summary']) ?></p>
<?php if ($outsideFilter): ?>
    <p class="help-note">This page is written for <?= $e(strtolower($forLine($page))) ?>, so it is not in your topics list.</p>
<?php endif; ?>
    <?= $noteBox() ?>
<?php if (count($article['toc']) > 1): ?>
    <nav class="help-toc" aria-label="On this page">
      <button type="button" class="help-disclosure" aria-expanded="false" aria-controls="help-toc">On this page</button>
      <ul class="help-disclosure-body" id="help-toc">
<?php foreach ($article['toc'] as $h): ?>
        <li><a href="#<?= $e($h['id']) ?>"><?= $e($h['text']) ?></a></li>
<?php endforeach; ?>
      </ul>
    </nav>
<?php endif; ?>
    <div class="help-article"><?= $article['html'] ?></div>
<?php if ($page['isIndex']):
      $children = [];
      foreach ($sections as $section) { if ($section['index']['slug'] === $page['slug']) $children = $section['pages']; }
      // Pages of this section that the reader's filter hides (none: the section is simply empty so far).
      $hiddenChildren = false;
      foreach (helpSections($pages) as $section) { if ($section['index']['slug'] === $page['slug']) $hiddenChildren = count($section['pages']) > count($children); } ?>
<?php if ($children): ?>
    <h2 id="in-this-section">In this section</h2>
    <ul class="help-index">
<?php foreach ($children as $p): ?>
      <li><a href="<?= $e(helpUrl($p['slug'])) ?>"><?= $e($p['title']) ?></a><span><?= $e($p['summary']) ?></span></li>
<?php endforeach; ?>
    </ul>
<?php elseif (!$showAll && $hiddenChildren): ?>
    <p>Nothing in this section is written for you. <a href="<?= $e($filterUrl(true)) ?>">Show everything</a></p>
<?php endif; ?>
<?php endif; ?>
    <nav class="help-pager" aria-label="More pages">
<?php if ($near['prev']): ?>
      <a class="help-prev" href="<?= $e(helpUrl($near['prev']['slug'])) ?>"><span>Previous</span><?= $e($near['prev']['slug'] === '' ? 'User manual' : $near['prev']['title']) ?></a>
<?php endif; ?>
<?php if ($near['next']): ?>
      <a class="help-next" href="<?= $e(helpUrl($near['next']['slug'])) ?>"><span>Next</span><?= $e($near['next']['title']) ?></a>
<?php endif; ?>
    </nav>
    <p class="help-for">For: <?= $e($forLine($page)) ?></p>
<?php endif; ?>
  </main>
</div>

<script src="/help/assets/help.js?v=<?= $assetStamp ?>" defer></script>
</body>
</html>
