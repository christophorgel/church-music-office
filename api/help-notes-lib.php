<?php
/**
 * api/help-notes-lib.php: the notes a church adds to pages of the user manual (table HelpNotes).
 *
 * The manual is the same for every church. A note is what one church adds to a page, say how it
 * handles something locally. One note per page, Markdown, written by an administrator on the
 * manual page. It is shown above the text of the page, in the manual, in the help inside the
 * app, and to the assistant.
 *
 * A note is kept under the address of its page. When a page moves, its old address goes into
 * the page's `aliases` and the note follows. A page shows one note: the one under its own
 * address, otherwise the one under the first of its former addresses that has one. A note no
 * page shows (its page is gone, or two pages that both had a note became one) is not lost:
 * administrators see it on /help/?notes=1 and can copy or delete it. Nothing else removes it.
 *
 * Only functions, no output when included. The caller decides who may write (helpNoteMayEdit).
 */

require_once __DIR__ . '/help-lib.php';
require_once __DIR__ . '/env-loader.php';   // church_format_instant(): note dates in the parish zone

const HELP_NOTE_MAX_LENGTH = 4000;

/** May this person write notes? Administrators. */
function helpNoteMayEdit(array $permissions): bool {
    return !empty($permissions['Admin']);
}

/** Every address of a page, its own first, then its former ones in order. */
function helpNoteSlugs(array $page): array {
    return array_values(array_unique(array_merge([$page['slug']], $page['aliases'])));
}

/**
 * The row of the note a page shows (with its id), null if none. Errors are the caller's.
 * The one under the page's own address counts before one under a former address, and former
 * addresses count in the order of `aliases`.
 */
function helpNoteRow(PDO $pdo, array $page): ?array {
    $slugs = helpNoteSlugs($page);
    $st = $pdo->prepare('SELECT id, PageSlug, Body, modified_at, modified_by FROM HelpNotes WHERE PageSlug IN ('
        . implode(',', array_fill(0, count($slugs), '?')) . ')');
    $st->execute($slugs);
    $rows = $st->fetchAll(PDO::FETCH_ASSOC);
    if (!$rows) return null;
    usort($rows, fn($a, $b) => array_search($a['PageSlug'], $slugs, true) <=> array_search($b['PageSlug'], $slugs, true));
    return $rows[0];
}

/**
 * The note of a page, null if it has none (or the table cannot be read: a page never fails
 * because of its note).
 * @return ?array{slug: string, body: string, modifiedAt: string, modifiedBy: string}
 */
function helpNoteFor(?PDO $pdo, array $page): ?array {
    if (!$pdo) return null;
    try {
        $row = helpNoteRow($pdo, $page);
    } catch (\Throwable $e) {
        error_log('[help] notes unavailable: ' . $e->getMessage());
        return null;
    }
    if (!$row || trim((string)$row['Body']) === '') return null;
    return ['slug' => (string)$row['PageSlug'], 'body' => (string)$row['Body'],
            'modifiedAt' => (string)($row['modified_at'] ?? ''), 'modifiedBy' => (string)($row['modified_by'] ?? '')];
}

/** What a note was when someone began to change it: '' for no note. See helpNoteSave(). */
function helpNoteVersion(?array $note): string {
    return $note ? substr(md5($note['modifiedAt'] . '|' . $note['body']), 0, 12) : '';
}

const HELP_NOTE_CHANGED = 'Someone else changed this note while you were writing. Copy your text, reload the page, and add it again.';

/**
 * Write the note of a page, the one the page shows (helpNoteRow). An empty text removes that
 * one only: a note the page does not show stays where it is, for /help/?notes=1, and a page
 * with such a note under a former address shows it from then on.
 * $from = helpNoteVersion() of the note the writer started from: when the note is another one by
 * now (a second administrator saved in between), nothing is written and `conflict` is set, so
 * that neither text is lost without anyone seeing it. null = write whatever is there.
 * @return array{ok: bool, error?: string, deleted?: bool, conflict?: bool}
 */
function helpNoteSave(PDO $pdo, array $pages, string $slug, string $body, string $by, ?string $from = null): array {
    $page = helpFindPage($pages, $slug);
    if (!$page) return ['ok' => false, 'error' => 'This page does not exist.'];
    $body = trim(str_replace(["\r\n", "\r"], "\n", $body));
    /* OLQA: the database runs without strict mode and would store broken bytes mangled instead of
       refusing them, so the text is checked here: the same answer as a refused write. */
    if (!mb_check_encoding($body, 'UTF-8')) return ['ok' => false, 'failed' => true, 'error' => 'Could not save.'];
    if (mb_strlen($body) > HELP_NOTE_MAX_LENGTH) {
        return ['ok' => false, 'error' => 'The note is too long. At most ' . HELP_NOTE_MAX_LENGTH . ' characters fit.'];
    }
    $by = mb_substr($by, 0, 64);
    $slugs = helpNoteSlugs($page);
    $in = implode(',', array_fill(0, count($slugs), '?'));

    $own = !$pdo->inTransaction();   // inside someone else's transaction, theirs decides
    if ($own) $pdo->beginTransaction();
    try {
        if ($from !== null) {
            // Read under lock, so that two saves of the same note are judged one after the other.
            $pdo->prepare("SELECT id FROM HelpNotes WHERE PageSlug IN ($in) FOR UPDATE")->execute($slugs);
            if (helpNoteVersion(helpNoteFor($pdo, $page)) !== $from) {
                if ($own) $pdo->rollBack();
                return ['ok' => false, 'conflict' => true, 'error' => HELP_NOTE_CHANGED];
            }
        }
        $row = helpNoteRow($pdo, $page);
        if ($body === '') {
            if ($row) $pdo->prepare('DELETE FROM HelpNotes WHERE id = ?')->execute([$row['id']]);
            if ($own) $pdo->commit();
            return ['ok' => true, 'deleted' => true];
        }
        if ($row) {
            /* The note the page shows. One under a former address moves to the current one: the
               current one is free, or its note would have been the one shown. */
            $pdo->prepare('UPDATE HelpNotes SET PageSlug = ?, Body = ?, modified_at = NOW(), modified_by = ? WHERE id = ?')
                ->execute([$page['slug'], $body, $by, $row['id']]);
        } else {
            $pdo->prepare('INSERT INTO HelpNotes (PageSlug, Body, created_at, created_by, modified_at, modified_by) VALUES (?, ?, NOW(), ?, NOW(), ?)')
                ->execute([$page['slug'], $body, $by, $by]);
        }
        if ($own) $pdo->commit();
        return ['ok' => true];
    } catch (\Throwable $e) {
        if ($own && $pdo->inTransaction()) $pdo->rollBack();
        /* Two people saving the first note of a page at the same moment: there is no row yet to
           hold, so the database stops one of them (a deadlock, or the address is taken). For
           that one it is the same thing: someone else wrote the note in between. */
        if ($from !== null && $e instanceof PDOException && in_array((int)($e->errorInfo[1] ?? 0), [1213, 1062], true)) {
            return ['ok' => false, 'conflict' => true, 'error' => HELP_NOTE_CHANGED];
        }
        error_log('[help] note not saved: ' . $e->getMessage());
        return ['ok' => false, 'failed' => true, 'error' => 'Could not save.'];
    }
}

/**
 * The text of every note by the address of its page, for search: the note each page shows.
 * @return array<string,string>
 */
function helpNoteTexts(?PDO $pdo, array $pages): array {
    if (!$pdo) return [];
    try {
        $rows = $pdo->query('SELECT PageSlug, Body FROM HelpNotes')->fetchAll(PDO::FETCH_KEY_PAIR);
    } catch (\Throwable $e) {
        error_log('[help] notes unavailable: ' . $e->getMessage());
        return [];
    }
    $out = [];
    foreach ($pages as $page) {
        // The note the page shows (helpNoteRow): the first of its addresses that has one.
        foreach (helpNoteSlugs($page) as $slug) {
            if (!isset($rows[$slug])) continue;
            if (trim((string)$rows[$slug]) !== '') $out[$page['slug']] = (string)$rows[$slug];
            break;
        }
    }
    return $out;
}

/**
 * Notes no page shows: their page is gone, or the page whose former address they are under
 * shows another note (helpNoteRow), as when two pages that both had a note became one. `page`
 * is the address of that page, null when there is none.
 * @return array<int,array{id:int, slug:string, body:string, modifiedAt:string, modifiedBy:string, page:?string}>
 */
function helpNotesWithoutPage(PDO $pdo, array $pages): array {
    $rows = $pdo->query('SELECT id, PageSlug, Body, modified_at, modified_by FROM HelpNotes ORDER BY PageSlug')->fetchAll(PDO::FETCH_ASSOC);
    $bySlug = array_column($rows, null, 'PageSlug');
    $shown = [];
    $pageOf = [];
    foreach ($pages as $page) {
        $first = true;
        foreach (helpNoteSlugs($page) as $slug) {
            $pageOf[$slug] ??= $page['slug'];
            if ($first && isset($bySlug[$slug])) { $shown[(int)$bySlug[$slug]['id']] = true; $first = false; }
        }
    }
    $out = [];
    foreach ($rows as $row) {
        if (isset($shown[(int)$row['id']])) continue;
        $out[] = ['id' => (int)$row['id'], 'slug' => (string)$row['PageSlug'], 'body' => (string)$row['Body'],
                  'modifiedAt' => (string)($row['modified_at'] ?? ''), 'modifiedBy' => (string)($row['modified_by'] ?? ''),
                  'page' => $pageOf[(string)$row['PageSlug']] ?? null];
    }
    return $out;
}

/** Remove a note no page shows (helpNotesWithoutPage). The note a page shows is removed on that page. */
function helpNoteDeleteWithoutPage(PDO $pdo, array $pages, int $id): bool {
    foreach (helpNotesWithoutPage($pdo, $pages) as $note) {
        if ($note['id'] === $id) {
            $pdo->prepare('DELETE FROM HelpNotes WHERE id = ?')->execute([$id]);
            return true;
        }
    }
    return false;
}

/**
 * A note as HTML. Markdown, raw HTML shown as text, no values filled in. Its headings carry no
 * id and are never the heading of the page: a note stands inside a page, and inside the app,
 * whose own ids and headings it must not take ("## Sign in" in a note is not the section "Sign
 * in" of the article).
 */
function helpNoteHtml(string $body): string {
    $html = helpRender($body)['html'];
    $html = (string)preg_replace('~<(h[1-6]) id="[^"]*">~', '<$1>', $html);
    return (string)preg_replace('~<(/?)h1>~', '<$1h3>', $html);
}

/**
 * Does a note show as anything? Markdown can be text and still print nothing (a link that is
 * only defined, an empty heading, a rule). Such a note is not put above a page: an empty box
 * would be. Administrators still get it in the editor, to fix or delete.
 */
function helpNoteShows(?array $note): bool {
    if (!$note) return false;
    return trim(strip_tags(helpNoteHtml($note['body']), '<img>')) !== '';
}

/** "by dana@example.org on 10/12/2026" for the line under a note. '' when nothing is known. */
function helpNoteEdited(?array $note): string {
    if (!$note) return '';
    $when = church_format_instant($note['modifiedAt'], 'n/j/Y', church_db_timezone());   // modified_at = NOW(): DB clock → the parish day
    $who = $note['modifiedBy'];
    return trim(($who !== '' ? "by $who " : '') . ($when !== '' ? "on $when" : ''));
}

/** The database for notes, null when it cannot be reached. */
function helpNotesDb(): ?PDO {
    static $db = false;
    if ($db === false) {
        try {
            require_once __DIR__ . '/db.php';
            $db = getDB();
        } catch (\Throwable $e) {
            error_log('[help] database unavailable: ' . $e->getMessage());
            $db = null;
        }
    }
    return $db;
}
