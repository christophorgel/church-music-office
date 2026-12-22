<?php
/**
 * api/help-lib.php: the user manual.
 *
 * One Markdown file per topic lives in help/content/. This library reads them and is the only
 * renderer: the manual website (help/index.php) and the in-app help (api/help.php) both go
 * through it, so a text is written once.
 *
 *   help/content/index.md               -> slug ''                 /help/
 *   help/content/services/index.md      -> slug 'services'         /help/?p=services
 *   help/content/services/add.md        -> slug 'services/add'     /help/?p=services/add
 *
 * The address carries the slug as ?p=…, so the manual needs no rewrite rule on the web server
 * (nginx does not read .htaccess). In a page, link to another page as /help/services/add; the
 * renderer turns that into the address.
 *
 * Front matter (flat `key: value` lines, lists as `[a, b]`, no YAML library):
 *
 *   ---
 *   title: Sign in and reset your password
 *   summary: One line for lists and search results.
 *   audience: [staff, musician]     who it is for: staff | musician | admin
 *   contexts: [Settings/users]      screens this page is THE help for (unique across pages)
 *   related: [Services]             screens whose help also lists this page
 *   order: 20                       position inside its section (default 100)
 *   aliases: [old/slug]             former slugs, so links and notes survive a rename
 *   start: 1                        listed under "Start here" on the home page, in this order
 *   ---
 *
 * Everything above the line `<!-- more -->` is the overview the in-app help shows. Without the
 * marker the first paragraph is the overview.
 *
 * Only functions, no output when included. Slugs are only ever matched against the scanned
 * list of files, never turned into a path.
 */

require_once __DIR__ . '/lib/Parsedown.php';

const HELP_AUDIENCES         = ['staff', 'musician', 'admin', 'director'];   // director: OLQA, the top admin (Superuser)
const HELP_MORE_MARKER       = '<!-- more -->';
const HELP_OVERVIEW_MAX_WORDS = 120;
const HELP_META_KEYS         = ['title', 'summary', 'audience', 'contexts', 'related', 'order', 'aliases', 'start'];
const HELP_LIST_KEYS         = ['audience', 'contexts', 'related', 'aliases'];
const HELP_SLUG_PATTERN      = '~^[a-z0-9]+(?:-[a-z0-9]+)*(?:/[a-z0-9]+(?:-[a-z0-9]+)*)?\z~';
/** The context a page claims to be the help of last resort. */
const HELP_CONTEXT_ANY       = '*';
/** The page about the phone app: the help for a screen of it that has no page of its own. */
const HELP_CONTEXT_MOBILE    = 'mobile:dashboard';
/** Longest screen key that is looked at. */
const HELP_CONTEXT_MAX_LENGTH = 120;
/** Longest question and most words helpSearch() works through. */
const HELP_SEARCH_MAX_LENGTH = 200;
const HELP_SEARCH_MAX_WORDS  = 12;

/** The folder of the pages. HELP_CONTENT_DIR is for tests only; nothing in the app defines it. */
function helpContentDir(): string {
    return defined('HELP_CONTENT_DIR') ? (string)HELP_CONTENT_DIR : dirname(__DIR__) . '/help/content';
}

/**
 * Split a file into front matter and body.
 * @return array{meta: array<string,mixed>, body: string, errors: string[]}
 */
function helpParseFrontMatter(string $raw): array {
    $raw = str_replace(["\r\n", "\r"], "\n", $raw);
    $errors = [];
    if (strncmp($raw, "---\n", 4) !== 0) {
        return ['meta' => [], 'body' => $raw, 'errors' => ['no front matter']];
    }
    $end = strpos($raw, "\n---\n", 3);
    if ($end === false) {
        return ['meta' => [], 'body' => $raw, 'errors' => ['front matter is not closed']];
    }
    $meta = [];
    foreach (explode("\n", substr($raw, 4, max(0, $end - 4))) as $n => $line) {
        if (trim($line) === '') continue;
        if (!preg_match('~^([a-z]+):\s*(.*)$~', $line, $m)) {
            $errors[] = 'front matter line ' . ($n + 2) . ' is not "key: value"';
            continue;
        }
        [, $key, $value] = $m;
        $value = trim($value);
        if (!in_array($key, HELP_META_KEYS, true)) { $errors[] = "unknown key \"$key\""; continue; }
        if (array_key_exists($key, $meta))          { $errors[] = "key \"$key\" twice"; continue; }
        if (in_array($key, HELP_LIST_KEYS, true)) {
            if (!preg_match('~^\[(.*)\]$~', $value, $l)) { $errors[] = "\"$key\" must be a list like [a, b]"; continue; }
            $meta[$key] = array_values(array_filter(array_map('trim', explode(',', $l[1])), fn($v) => $v !== ''));
        } elseif ($key === 'order' || $key === 'start') {
            if (!preg_match('~^\d+$~', $value)) { $errors[] = "\"$key\" must be a whole number"; continue; }
            $meta[$key] = (int)$value;
        } else {
            $meta[$key] = $value;
        }
    }
    return ['meta' => $meta, 'body' => ltrim(substr($raw, $end + 5), "\n"), 'errors' => $errors];
}

/** Slug of a content file from its path relative to the content folder, null if it is not a valid one. */
function helpSlugForFile(string $relativePath): ?string {
    if (!preg_match('~^(.*)\.md$~', $relativePath, $m)) return null;
    $slug = $m[1];
    if ($slug === 'index') return '';
    if (substr($slug, -6) === '/index') {
        $slug = substr($slug, 0, -6);
        if (strpos($slug, '/') !== false) return null;   // sections do not nest
    }
    return preg_match(HELP_SLUG_PATTERN, $slug) ? $slug : null;
}

/**
 * Read every page (front matter only, the body stays on disk).
 * @return array{pages: array<string,array>, errors: string[]}  pages keyed by slug
 */
function helpLoadPages(?string $dir = null): array {
    $dir = $dir ?? helpContentDir();
    $pages = [];
    $errors = [];
    if (!is_dir($dir)) return ['pages' => [], 'errors' => ["content folder missing: $dir"]];

    $files = [];
    $iter = new RecursiveIteratorIterator(new RecursiveDirectoryIterator($dir, FilesystemIterator::SKIP_DOTS));
    foreach ($iter as $file) {
        if ($file->isFile() && $file->getExtension() === 'md') {
            $files[] = str_replace('\\', '/', substr($file->getPathname(), strlen($dir) + 1));
        }
    }
    sort($files);

    foreach ($files as $rel) {
        $slug = helpSlugForFile($rel);
        if ($slug === null) { $errors[] = "$rel: not a valid page path (lowercase words with hyphens, one folder deep)"; continue; }
        if (isset($pages[$slug])) { $errors[] = "$rel: same address as {$pages[$slug]['file']}"; continue; }
        $parsed = helpParseFrontMatter(mb_scrub((string)file_get_contents("$dir/$rel"), 'UTF-8'));
        foreach ($parsed['errors'] as $e) $errors[] = "$rel: $e";
        $meta = $parsed['meta'];
        $isIndex = basename($rel) === 'index.md';
        $pages[$slug] = [
            'slug'     => $slug,
            'file'     => $rel,
            'title'    => (string)($meta['title'] ?? ''),
            'summary'  => (string)($meta['summary'] ?? ''),
            'audience' => $meta['audience'] ?? [],
            'contexts' => $meta['contexts'] ?? [],
            'related'  => $meta['related'] ?? [],
            'aliases'  => $meta['aliases'] ?? [],
            'order'    => $meta['order'] ?? 100,
            'start'    => $meta['start'] ?? null,
            'section'  => $slug === '' ? '' : explode('/', $slug)[0],
            'isIndex'  => $isIndex,
            'mtime'    => (int)@filemtime("$dir/$rel"),
        ];
    }
    return ['pages' => $pages, 'errors' => $errors];
}

/** Pages of this instance, read once per request. */
function helpPages(): array {
    static $pages = null;
    return $pages ??= helpLoadPages()['pages'];
}

/** Is this a slug the manual could have? '' is the home page. Says nothing about whether it exists. */
function helpIsSlug(string $slug): bool {
    return $slug === '' || (strlen($slug) <= 120 && preg_match(HELP_SLUG_PATTERN, $slug) === 1);
}

/** The page for a slug or for one of its former slugs, null if there is none. */
function helpFindPage(array $pages, string $slug): ?array {
    if (!helpIsSlug($slug)) return null;
    if (isset($pages[$slug])) return $pages[$slug];
    foreach ($pages as $page) {
        if (in_array($slug, $page['aliases'], true)) return $page;
    }
    return null;
}

/**
 * Body of a page as written (front matter removed). A byte that is not UTF-8 becomes "?", so
 * that it costs one character and not the paragraph around it (the content check reports it).
 */
function helpPageBody(array $page, ?string $dir = null): string {
    $raw = @file_get_contents(($dir ?? helpContentDir()) . '/' . $page['file']);
    return $raw === false ? '' : helpParseFrontMatter(mb_scrub($raw, 'UTF-8'))['body'];
}

/**
 * Indexes of the lines that are not inside a fenced code block (``` or ~~~), fence lines left
 * out. What looks like a marker or a heading inside a code sample is neither. A block ends as
 * Markdown ends it: on a fence of the same character, at least as long, alone on its line.
 * @param string[] $lines
 * @return int[]
 */
function helpLinesOutsideCode(array $lines): array {
    $outside = [];
    $fence = null;
    foreach ($lines as $i => $line) {
        if (preg_match('~^\s{0,3}(`{3,}|\~{3,})~', $line, $m)) {
            if ($fence === null) {
                // ```x``` at the start of a line is a code span, not the start of a block.
                if ($m[1][0] === '`' && strpos(substr(ltrim($line), strlen($m[1])), '`') !== false) { $outside[] = $i; continue; }
                $fence = $m[1];
            }
            elseif ($m[1][0] === $fence[0] && strlen($m[1]) >= strlen($fence) && trim($line) === $m[1]) $fence = null;
            continue;
        }
        if ($fence === null) $outside[] = $i;
    }
    return $outside;
}

/**
 * Overview and full text of a body.
 * @return array{overview: string, article: string, marked: bool}
 */
function helpSplitOverview(string $body): array {
    $body = str_replace(["\r\n", "\r"], "\n", $body);
    $lines = explode("\n", $body);
    foreach (helpLinesOutsideCode($lines) as $i) {
        if (trim($lines[$i]) !== HELP_MORE_MARKER) continue;
        $overview = rtrim(implode("\n", array_slice($lines, 0, $i)));
        $rest = ltrim(implode("\n", array_slice($lines, $i + 1)), "\n");
        return ['overview' => $overview, 'article' => rtrim($overview . "\n\n" . $rest), 'marked' => true];
    }
    // No marker: the first paragraph that is not a heading.
    $overview = '';
    foreach (preg_split('~\n\s*\n~', trim($body)) as $block) {
        if ($block !== '' && $block[0] !== '#') { $overview = trim($block); break; }
    }
    return ['overview' => $overview, 'article' => rtrim($body), 'marked' => false];
}

/** Words of a Markdown text as a reader counts them. */
function helpWordCount(string $markdown): int {
    $text = preg_replace('~\[([^\]]*)\]\([^)]*\)~', '$1', $markdown);   // links: keep the label
    // A word has a letter or a digit: list dashes, table bars and stray punctuation do not count.
    return (int)preg_match_all('~[^\s#*_`>|]*[\p{L}\p{N}][^\s#*_`>|]*~u', (string)$text);
}

/** Anchor for a heading: "Reset your password" -> "reset-your-password". */
function helpAnchor(string $text): string {
    $a = strtolower(trim(html_entity_decode(strip_tags($text), ENT_QUOTES)));
    $a = trim((string)preg_replace('~[^a-z0-9]+~', '-', $a), '-');
    return $a !== '' ? $a : 'section';
}

/**
 * Markdown to HTML. Raw HTML in the text is shown as text, never run (safe mode).
 * Headings of level 2 and 3 get an id, tables a scroll wrapper.
 * @return array{html: string, toc: array<int,array{id:string,text:string}>}  toc = the level 2 headings
 */
function helpRender(string $markdown): array {
    static $parser = null;
    if ($parser === null) {
        $parser = new Parsedown();
        $parser->setSafeMode(true);
    }
    $html = $parser->text($markdown);

    $toc = [];
    $used = [];
    $html = preg_replace_callback('~<h([23])>(.*?)</h\1>~s', function ($m) use (&$toc, &$used) {
        $id = helpAnchor($m[2]);
        $base = $id;
        for ($n = 2; isset($used[$id]); $n++) $id = "$base-$n";
        $used[$id] = true;
        if ($m[1] === '2') $toc[] = ['id' => $id, 'text' => html_entity_decode(strip_tags($m[2]), ENT_QUOTES)];
        return "<h{$m[1]} id=\"$id\">{$m[2]}</h{$m[1]}>";
    }, $html);

    // Links between pages are written /help/services/add; their address is helpUrl().
    $html = preg_replace_callback('~href="/help/([a-z0-9][a-z0-9/-]*)(#[^"]*)?"~', function ($m) {
        if (strncmp($m[1], 'assets/', 7) === 0) return $m[0];
        return 'href="' . helpUrl(rtrim($m[1], '/')) . ($m[2] ?? '') . '"';
    }, (string)$html);

    $html = str_replace(['<table>', '</table>'], ['<div class="help-table"><table>', '</table></div>'], (string)$html);
    return ['html' => $html, 'toc' => $toc];
}

/**
 * A Markdown text with its links between pages as addresses: [x](/help/services/add) becomes
 * [x](/help/?p=services/add). For readers of the Markdown itself (the app's assistant);
 * helpRender() does the same for the HTML.
 */
function helpLinkedMarkdown(string $markdown): string {
    return (string)preg_replace_callback('~\]\(\s*/help/([a-z0-9][a-z0-9/-]*)?(#[^)\s]*)?(?=[)\s])~', function ($m) {
        $slug = $m[1] ?? '';
        if (strncmp($slug, 'assets/', 7) === 0) return $m[0];
        return '](' . helpUrl(rtrim($slug, '/')) . ($m[2] ?? '');
    }, $markdown);
}

/** Links and images of a Markdown text that point into the manual: ['/help/…', …]. */
function helpInternalTargets(string $markdown): array {
    preg_match_all('~\]\(\s*(/help/[^)\s]*)~', $markdown, $m);
    return array_values(array_unique($m[1]));
}

/** Address of a page: '/help/' for the home page, '/help/?p=services/add' for the others. */
function helpUrl(string $slug): string {
    return $slug === '' ? '/help/' : '/help/?p=' . $slug;
}

// ── Who reads ──────────────────────────────────────────────────────────────────────────────

/**
 * Audiences of a signed-in person, from the permissions in the session. Everyone is a musician
 * reader. Someone who plans or maintains is staff. OLQA: the top admin (Superuser = Admin without
 * restrictions, api/login-session-lib.php) is also "director", for the menus only they see.
 * This only orders and filters the manual, it protects nothing: every signed-in person may read every page.
 * @return string[]
 */
function helpAudiencesFor(array $permissions): array {
    $on = fn(string $p) => !empty($permissions[$p]);
    $audiences = ['musician'];
    $staff = false;
    foreach (['Admin', 'Settings', 'Services', 'Schoolservice', 'Budget', 'Staff', 'Complete', 'MusicEditor', 'Todo'] as $p) {
        if ($on($p)) { $staff = true; break; }
    }
    if ($staff) $audiences[] = 'staff';
    if ($on('Admin')) $audiences[] = 'admin';
    if ($on('Superuser')) $audiences[] = 'director';
    return $audiences;
}

/** Is the page written for one of these audiences? $audiences null = no filter. */
function helpIsFor(array $page, ?array $audiences): bool {
    if ($audiences === null) return true;
    return (bool)array_intersect($page['audience'], $audiences);
}

// ── Order and navigation ───────────────────────────────────────────────────────────────────

/**
 * The manual as sections: [['index' => page, 'pages' => [page, …]], …], sections and their pages
 * in `order`, then by title. A folder without index.md is left out (the content test reports it).
 */
function helpSections(array $pages, ?array $audiences = null): array {
    $byOrder = fn(array $a, array $b) => [$a['order'], $a['title']] <=> [$b['order'], $b['title']];
    $sections = [];
    foreach ($pages as $page) {
        if ($page['isIndex'] && $page['slug'] !== '') $sections[$page['slug']] = ['index' => $page, 'pages' => []];
    }
    foreach ($pages as $page) {
        if ($page['isIndex'] || !isset($sections[$page['section']])) continue;
        if (helpIsFor($page, $audiences)) $sections[$page['section']]['pages'][] = $page;
    }
    foreach ($sections as $slug => &$section) {
        usort($section['pages'], $byOrder);
        // A section with nothing for this reader is left out, unless the section page itself is for them.
        if (!$section['pages'] && !helpIsFor($section['index'], $audiences)) unset($sections[$slug]);
    }
    unset($section);
    uasort($sections, fn($a, $b) => $byOrder($a['index'], $b['index']));
    return array_values($sections);
}

/** Every page in reading order: home, then each section page followed by its articles. */
function helpReadingOrder(array $pages, ?array $audiences = null): array {
    $list = isset($pages['']) ? [$pages['']] : [];
    foreach (helpSections($pages, $audiences) as $section) {
        $list[] = $section['index'];
        foreach ($section['pages'] as $page) $list[] = $page;
    }
    return $list;
}

/** @return array{prev: ?array, next: ?array} neighbors in reading order (null at the ends or if not listed) */
function helpNeighbors(array $pages, string $slug, ?array $audiences = null): array {
    $list = helpReadingOrder($pages, $audiences);
    foreach ($list as $i => $page) {
        if ($page['slug'] === $slug) return ['prev' => $list[$i - 1] ?? null, 'next' => $list[$i + 1] ?? null];
    }
    return ['prev' => null, 'next' => null];
}

/** Pages for "Start here" on the home page, in their `start` order. */
function helpStartPages(array $pages, ?array $audiences = null): array {
    $list = array_filter($pages, fn($p) => $p['start'] !== null && helpIsFor($p, $audiences));
    usort($list, fn($a, $b) => [$a['start'], $a['title']] <=> [$b['start'], $b['title']]);
    return array_values($list);
}

// ── Help for a screen ──────────────────────────────────────────────────────────────────────

/**
 * A screen key and what it is part of, nearest first: 'Settings/users' → ['Settings/users',
 * 'Settings']. Empty for no key and for something too long to be one.
 * @return string[]
 */
function helpContextChain(string $context): array {
    $context = trim($context);
    if ($context === '' || strlen($context) > HELP_CONTEXT_MAX_LENGTH) return [];
    $chain = [];
    $parts = explode('/', $context);
    while ($parts) { $chain[] = implode('/', $parts); array_pop($parts); }
    return $chain;
}

/**
 * The page that is the help for a screen. 'Settings/users' falls back to 'Settings', a screen
 * of the phone app ('mobile:services') to the page about the phone app (HELP_CONTEXT_MOBILE),
 * then to the keys in $fallbacks (a dialog names 'dialog:service' or 'dialog:archive' there, for
 * a layout that has no page of its own), then to the page that claims HELP_CONTEXT_ANY.
 * @param string[] $fallbacks
 * @return ?array{page: array, matched: string, exact: bool}
 */
function helpPageForContext(array $pages, string $context, array $fallbacks = []): ?array {
    $tries = helpContextChain($context);
    $named = (bool)$tries;   // no key asks for nothing in particular
    if ($named && str_starts_with($tries[0], 'mobile:') && $tries[0] !== HELP_CONTEXT_MOBILE) $tries[] = HELP_CONTEXT_MOBILE;
    foreach (array_slice($fallbacks, 0, 3) as $key) {
        if (is_string($key) && $key !== '' && strlen($key) <= HELP_CONTEXT_MAX_LENGTH && !in_array($key, $tries, true)) $tries[] = $key;
    }
    if (!in_array(HELP_CONTEXT_ANY, $tries, true)) $tries[] = HELP_CONTEXT_ANY;
    foreach ($tries as $i => $key) {
        foreach ($pages as $page) {
            if (in_array($key, $page['contexts'], true)) return ['page' => $page, 'matched' => $key, 'exact' => $named && $i === 0];
        }
    }
    return null;
}

/** Longest list of further pages the help for a screen offers. */
const HELP_RELATED_MAX = 5;

/**
 * Further pages for a screen: those that name it (or the tab it belongs to) in `related`, in
 * reading order, without the page that is already shown.
 * @return array<int,array> pages
 */
function helpRelatedPages(array $pages, string $context, string $shownSlug): array {
    $keys = helpContextChain($context);
    $out = [];
    foreach (helpReadingOrder($pages) as $page) {
        if ($page['slug'] === $shownSlug || !array_intersect($keys, $page['related'])) continue;
        $out[] = $page;
        if (count($out) === HELP_RELATED_MAX) break;
    }
    return $out;
}

// ── Search ─────────────────────────────────────────────────────────────────────────────────

/**
 * What the search box looks through: title, summary and headings of every page.
 * @return array<int,array{slug:string,url:string,title:string,summary:string,section:string,audience:string[],headings:string[]}>
 */
function helpSearchIndex(array $pages, ?string $dir = null): array {
    $out = [];
    foreach (helpReadingOrder($pages) as $page) {
        $lines = explode("\n", str_replace(["\r\n", "\r"], "\n", helpPageBody($page, $dir)));
        $text = implode("\n", array_map(fn($i) => $lines[$i], helpLinesOutsideCode($lines)));
        preg_match_all('~^#{2,3}\s+(.+?)\s*#*$~m', $text, $m);
        $sectionTitle = $page['section'] !== '' && isset($pages[$page['section']]) && !$page['isIndex']
            ? $pages[$page['section']]['title'] : '';
        $out[] = [
            'slug'     => $page['slug'],
            'url'      => helpUrl($page['slug']),
            'title'    => $page['title'],
            'summary'  => $page['summary'],
            'section'  => $sectionTitle,
            'audience' => $page['audience'],
            'headings' => $m[1],
        ];
    }
    return $out;
}

/** Words of a question that say nothing about its subject. */
const HELP_SEARCH_FILLER = ['how', 'what', 'where', 'when', 'why', 'who', 'which', 'the', 'and', 'for', 'can', 'does',
    'you', 'your', 'with', 'this', 'that', 'are', 'not', 'from', 'into', 'there', 'have', 'has', 'want', 'need'];

/**
 * Pages that answer a question, best first: those that contain most of its words, a word in the
 * title counting more than one in a heading, the summary or the text. Unlike the search box,
 * which only has titles, summaries and headings and wants every word, this reads the text of
 * the pages too and takes a whole sentence as a question (for the app's assistant).
 * @param array<string,string> $more  further text of a page by slug, searched like its own text
 *                                    (what a church added to the page)
 * @return array<int,array{slug:string,url:string,title:string,summary:string,section:string,audience:string[],heading:string}>
 */
function helpSearch(array $pages, string $query, int $limit = 8, ?string $dir = null, array $more = []): array {
    // Bounded before any work is done on it: every word is searched for in every page.
    $query = mb_substr($query, 0, HELP_SEARCH_MAX_LENGTH);
    $limit = max(1, min(20, $limit));
    $all = array_values(array_unique(preg_split('~[^\p{L}\p{N}]+~u', mb_strtolower($query), -1, PREG_SPLIT_NO_EMPTY)));
    $words = array_values(array_filter($all, fn($w) => mb_strlen($w) >= 3 && !in_array($w, HELP_SEARCH_FILLER, true)));
    if (!$words) $words = $all;   // a question made of short words only: take it as it is
    if (!$words) return [];
    $words = array_slice($words, 0, HELP_SEARCH_MAX_WORDS);
    $hits = [];
    foreach (helpSearchIndex($pages, $dir) as $i => $entry) {
        $title = mb_strtolower($entry['title']);
        $summary = mb_strtolower($entry['summary']);
        $headings = mb_strtolower(implode("\n", $entry['headings']));
        $body = mb_strtolower(helpPageBody($pages[$entry['slug']], $dir) . "\n" . ($more[$entry['slug']] ?? ''));
        $score = 0;
        $matched = 0;
        $heading = '';
        foreach ($words as $word) {
            $worth = 0;
            if (str_contains($title, $word)) $worth = 10;
            elseif (str_contains($headings, $word)) {
                $worth = 4;
                foreach ($entry['headings'] as $h) {
                    if ($heading === '' && str_contains(mb_strtolower($h), $word)) $heading = $h;
                }
            }
            elseif (str_contains($summary, $word)) $worth = 2;
            elseif (str_contains($body, $word)) $worth = 1;
            if ($worth > 0) { $matched++; $score += $worth; }
        }
        if ($matched > 0) $hits[] = ['matched' => $matched, 'score' => $score, 'order' => $i, 'entry' => $entry + ['heading' => $heading]];
    }
    usort($hits, fn($a, $b) => [$b['matched'], $b['score'], $a['order']] <=> [$a['matched'], $a['score'], $b['order']]);
    $out = [];
    foreach (array_slice($hits, 0, $limit) as $hit) {
        unset($hit['entry']['headings']);
        $out[] = $hit['entry'];
    }
    return $out;
}

/** Changes when a page is edited or added: tells the app that help it fetched earlier is out of date. */
function helpContentStamp(array $pages): string {
    $latest = 0;
    foreach ($pages as $page) $latest = max($latest, $page['mtime']);
    return substr(md5($latest . ':' . count($pages)), 0, 8);
}

// ── Checks (used by the content test, cheap enough to keep next to the rules they check) ──

/**
 * Everything wrong with the content as a whole. Empty = fine.
 * @return string[]
 */
function helpContentProblems(?string $dir = null): array {
    $dir = $dir ?? helpContentDir();
    $loaded = helpLoadPages($dir);
    $pages = $loaded['pages'];
    $problems = $loaded['errors'];
    if (!isset($pages[''])) $problems[] = 'index.md (the manual home) is missing';

    $claimed = [];   // context → file
    $slugs = [];     // slug or alias → file
    foreach ($pages as $page) {
        $f = $page['file'];
        if ($page['title'] === '')   $problems[] = "$f: title is missing";
        if ($page['summary'] === '') $problems[] = "$f: summary is missing";
        if (strpos($page['title'] . $page['summary'], '{{') !== false) $problems[] = "$f: title and summary are shown as written, {{…}} is not filled in there";
        if (!$page['audience'])      $problems[] = "$f: audience is missing";
        foreach ($page['audience'] as $a) {
            if (!in_array($a, HELP_AUDIENCES, true)) $problems[] = "$f: unknown audience \"$a\"";
        }
        if ($page['section'] !== '' && !isset($pages[$page['section']])) {
            $problems[] = "$f: its folder has no index.md";
        }
        if ($page['slug'] !== '' && !$page['isIndex'] && strpos($page['slug'], '/') === false) {
            $problems[] = "$f: a page lives in a section folder (only index.md sits at the top)";
        }
        foreach (array_merge([$page['slug']], $page['aliases']) as $s) {
            if (!helpIsSlug($s))      $problems[] = "$f: \"$s\" is not a valid slug";
            elseif (isset($slugs[$s])) $problems[] = "$f: slug \"$s\" is also used by {$slugs[$s]}";
            $slugs[$s] = $f;
        }
        foreach ($page['contexts'] as $c) {
            if (isset($claimed[$c])) $problems[] = "$f: context \"$c\" is already the page {$claimed[$c]}";
            $claimed[$c] = $f;
        }

        $body = helpPageBody($page, $dir);
        if (trim($body) === '') { $problems[] = "$f: no text"; continue; }
        if (!mb_check_encoding((string)file_get_contents("$dir/$f"), 'UTF-8')) $problems[] = "$f: is not saved as UTF-8";
        $parts = helpSplitOverview($body);
        // What is left of a marker in the text: a second one, a misspelled one, one inside a line.
        $lines = explode("\n", $parts['article']);
        foreach (helpLinesOutsideCode($lines) as $n) {
            if (!preg_match('~<!--\s*more\s*-->~i', (string)preg_replace('~(?<!`)(`+)(?!`).*?(?<!`)\1(?!`)~', '', $lines[$n]), $found)) continue;
            $problems[] = "$f: \"{$found[0]}\" would be printed on the page (the marker is written exactly "
                . HELP_MORE_MARKER . ', once, on a line of its own)';
            break;
        }
        if ($parts['overview'] === '') $problems[] = "$f: no overview (text above " . HELP_MORE_MARKER . ')';
        $words = helpWordCount($parts['overview']);
        if ($words > HELP_OVERVIEW_MAX_WORDS) {
            $problems[] = "$f: the overview has $words words, at most " . HELP_OVERVIEW_MAX_WORDS . ' fit the in-app help';
        }

        foreach (helpInternalTargets($body) as $target) {
            if (strncmp($target, '/help/assets/', 13) === 0) {
                $path = (string)parse_url($target, PHP_URL_PATH);
                if (!is_file(dirname($dir) . substr($path, 5))) $problems[] = "$f: file $path does not exist";
                continue;
            }
            // The form helpRender() turns into an address: /help/<page>, optionally with #anchor.
            if (!preg_match('~^/help/([a-z0-9][a-z0-9/-]*)?(#.*)?$~', $target, $t)) {
                $problems[] = "$f: link $target is not written as /help/<section>/<page>";
                continue;
            }
            $slug = trim($t[1] ?? '', '/');
            if (!isset($pages[$slug])) $problems[] = "$f: link to $target, but there is no page \"$slug\"";
        }
        try {
            $html = helpRender($parts['article'])['html'];
            if (strpos($html, '<h1') !== false) $problems[] = "$f: no level 1 heading in the text, the title is the heading";
            /* A heading is also an entry of the contents list and of search, which show it as
               written: no short code there. Asked of the rendered page, so that every way to
               write a heading counts and a short code shown as code does not. */
            preg_match_all('~<h[1-6][^>]*>(.*?)</h[1-6]>~s', $html, $headings);
            foreach ($headings[1] as $heading) {
                if (strpos((string)preg_replace('~<code>.*?</code>~s', '', $heading), '{{') === false) continue;
                $problems[] = "$f: a heading takes no {{…}} (the contents list and search show it as written): " . preg_replace('~\s+~', ' ', html_entity_decode(strip_tags($heading), ENT_QUOTES));
            }
        } catch (\Throwable $e) {
            $problems[] = "$f: does not render: " . $e->getMessage();
        }
    }
    if (!isset($claimed[HELP_CONTEXT_ANY])) $problems[] = 'no page claims the context "*" (the help of last resort)';
    return $problems;
}
