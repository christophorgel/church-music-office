# Working in this repository

Church Music Office: the music office app of a parish (service planning, choirs, the practice page,
a music archive, to-do lists, timesheets and check requests, budget, and the director's own areas).
PHP 8.3 without a framework, MariaDB, vanilla JavaScript ES modules, no build step. The design
system is in `DESIGN.md`.

## How changes reach the app

- Keep a test checkout next to the live one and develop only there. A test and a live instance may
  share one database; then a migration run from test is live at once, so migrations must be
  additive and backward compatible.
- There is no CI. Run the tests that touch your change yourself (see "Check it"), or all of them with
  `scripts/tests/run-all.sh` (`--with-db` against a test database).

## Where things are

| Path | What |
|---|---|
| `index.php`, `src/app.js` | The desktop app shell. Its tabs are listed in `src/core/tabs.js` |
| `modules/<Name>/` | One folder per tab: `<Name>.php` (markup), `<Name>.js`, `<Name>.css` |
| `modale/`, `src/components/` | Dialogs and shared components |
| `layouts/*.json` | Layouts of the service and archive dialogs (also edited per instance in Settings) |
| `mobile/` | The phone app for choir members |
| `practice/` | The practice page choir members open from a link in their email, without signing in. It has no link to the manual |
| `api/` | Endpoints. All table reads and writes go through `api/db-proxy.php` |
| `migrations/`, `data/schema.sql` | Schema changes: a migration file, then `scripts/dump-schema.sh` rewrites `data/schema.sql` from the live database |
| `help/`, `api/help-lib.php`, `scripts/help/` | The user manual (see below) |
| `scripts/tests/` | Tests, one file each, run with `php` or `node`. `scripts/tests/run-all.sh` runs them all (`--with-db` on the server); the nightly deploy runs it and rolls back on a red test |

## Dates and times

Every day, month and time in the app is the parish's, in its time zone: `APP_TIMEZONE` in the
`.env` (America/Los_Angeles at OLQA, America/Chicago at St. Ignatius). That holds everywhere: "today", what counts as past, the
month a picker opens on, what the screens, emails, PDFs, calendar feed, file names and the
assistant say, and when a cron job acts. The browser only supplies the current moment, never its
own zone, and the server's clock, PHP's zone and the database's zone do not stand in for the
parish either.

| A value | Is kept as | Goes through |
|---|---|---|
| a day (a service's `Datum`, `availability_end`, due dates) | `'YYYY-MM-DD'` (a month `'YYYY-MM'`) | compared and counted as a string, never a `Date` |
| a time of day (`Uhrzeit`, warm-up) | `'HH:MM'` | the parish's wall clock |
| a service's moment (day + time) | the two strings | `eventInstant()` / `church_event_instant()` |
| a moment (`created_at`, `LastSeen`, `CompletedAt`) | OLQA: SQL `NOW()`/`CURRENT_TIMESTAMP` on the database clock (Europe/Berlin), PHP-written stamps in UTC | shown, cut to a day or grouped by month in the parish zone |
| a parish wall-clock time (`AuditionAt`, `BookedAt`, timesheet `SubmittedAt`, `arNow()`/`schNow()`/`tsNowLocal()`) | `'YYYY-MM-DD HH:MM:SS'` in parish time | formatted as text (`church_format_wall()`, `formatDay()` + `formatClock()`), never as a moment |

- In the browser and the phone app: `src/core/parish-time.js` (`parishToday()`, `parishNow()`,
  `addDays()`, `formatDay()`, `formatDayRange()`, `instantDay()`, `formatInstant()`,
  `eventInstant()` …). It imports nothing, so node tests load it. A page gets the zone from
  `window.appSettings.timeZone` (`index.php`, `mobile/index.php`).
- On the server: the `church_*` functions in `api/env-loader.php` (`church_today()`,
  `church_now()`, `church_utc_stamp()`, `church_instant_day()`, `church_day_bounds_utc()`,
  `church_event_instant()`, `church_cron_due()` …). The loader sets PHP's zone to UTC.
- **OLQA: the database clock is not UTC.** MariaDB runs with `time_zone=SYSTEM` (the server is in
  Europe/Berlin), and the database is shared by olqa-test and live, so its session zone is left as
  it is (St. Ignatius sets `+00:00` in `api/db.php`; OLQA does not). `NOW()`/`CURRENT_TIMESTAMP`
  columns are Berlin time, PHP-written ones (`church_utc_stamp()`, db-proxy's `created_at`/
  `modified_at`) UTC. Read a `NOW()` column with the zone: `parseInstant(x)` / `formatInstant(x)`
  default to `window.appSettings.dbTimeZone`, pass `'UTC'` for PHP-written columns; on the server
  `church_parse_instant($x, church_db_timezone())`, `church_format_instant($x, $f, church_db_timezone())`,
  and `church_day_bounds_db()` / `church_db_stamp()` to compare such a column with a parish day.
  `church_format_clock()` formats a time of day.
- Not in the browser: `getFullYear()`, `getMonth()`, `getDate()`, `getDay()`, `getHours()`,
  `toLocaleDateString()`, `toISOString()` for a day, `new Date('2026-10-18')` (midnight UTC, the
  day before in Chicago). Not on the server: `date('Y-m-d')`, `strtotime()`, `CURDATE()` for a
  day. `scripts/tests/test-time-rules.mjs` fails on them; a line that is right as it is says so
  with a `parish-time-ok: <reason>` comment. `scripts/tests/time-rules-todo.json` listed the files
  that broke the rules when the check began; it has been empty since they were converted, and
  nothing goes back on it: convert the line or mark it.
- Still in parish wall time, not a moment: `Dienste.ReportedAt` (written by `licenseReportNow()`)
  and the wall-clock columns in the table above. Do not read them with `instantDay()` /
  `church_format_instant()`.
- Cron runs in UTC. A job that works by the parish day runs after midnight in every US zone; one
  meant for a parish hour runs hourly and asks `church_cron_due()`, which is true from that hour to
  midnight, so the job keeps its own "done" marker (`scripts/lib/email-digest-lib.php`,
  `scripts/README.md`).

## The user manual

The app has a user manual for the people who use it, at `/help/`. Its pages are the Markdown
files in `help/content/`. `api/help-lib.php` is the only code that reads and renders them, for
the manual website (`help/index.php`) and for the app (`api/help.php`), so a text is written
once.

The in-app assistant reads the same pages through two tools in `api/ai-tools.php`: `search_help`
and `get_help_page`. A page that is wrong in the manual is wrong in the assistant's answers too.

### Keep it true

- **A change to what a user sees or does updates the manual in the same commit.** That
  covers labels and button names, fields, steps, messages, settings, access rights, emails and
  generated files. If the page that describes the screen does not exist yet, say so in the commit
  message.
- **Describe only what you confirmed** in the running app or, failing that, in the code. Quote
  button names and messages exactly as the app shows them. Do not describe planned behavior.
- A change to a place where screens are made (`modules/`, `modale/`, `layouts/`, `mobile/`,
  `src/components/`, `src/core/tabs.js`, `index.php`, `reset-password.php`; stylesheets aside)
  that changes no page in `help/content/` should say in its commit message why no page needed
  to change.

### Write a page

One file per task, in the folder of its section: `help/content/<section>/<page>.md`. The folder's
`index.md` is the section page, and every section folder needs one. Sections do not nest: a page
is exactly one folder deep, and only `index.md` (the manual's home) sits at the top. File names
are lowercase words with hyphens and become the address (`/help/?p=<section>/<page>`).

```markdown
---
title: Sign in and reset your password
summary: One line for lists and search results.
audience: [staff, musician]
order: 10
---

The overview: what this is and the short answer, in at most 120 words.

<!-- more -->

## A heading

The rest of the article.
```

| Key | Meaning |
|---|---|
| `title` | Names the task ("Send music to your cantors"), not the module ("Emails"). It is the page's only level 1 heading; start the text at level 2. |
| `summary` | One sentence, shown in lists and search results. |
| `audience` | Who it is for: `staff`, `musician`, `admin`, `director` (the top admin, for the areas only they see). Filters lists and search, protects nothing. |
| `order` | Position inside the section. Lower comes first. |
| `contexts` | Screens this page is the help for. A screen can have only one such page. A key is a tab's key from `src/core/tabs.js` (`Services`), a tab and a view inside it (`Settings/users`), a dialog layout (`dialog:mass`, from `layouts/mass.json`), or a tab of the phone app (`mobile:dashboard`). `Settings/users` falls back to `Settings`, a screen of the phone app (`mobile:services`) to the page for `mobile:dashboard`, and anything unknown to `*`, the page of last resort, so a misspelled key fails quietly: check it against the code. |
| `related` | Screens whose help also lists this page under "Related", by the same keys as `contexts`. Naming a tab covers its views. |
| `aliases` | Former addresses of the page. Add the old one whenever a file is renamed or moved. |
| `start` | Lists the page under "Start here" on the manual's home page, in this order. |

- Everything above `<!-- more -->` is the overview. `api/help.php?action=context` returns it as
  the help for a screen, so keep it to what someone needs in the moment.
- Link to other pages as `[text](/help/services/add)`. The renderer turns that into the page's
  address.
- Name buttons and fields with `{{ui:Sign Out}}`, not with bold text. It prints the same, and
  `scripts/tests/test-help-references.php` fails when those words no longer occur in the app.
- Values of this church are filled in when the page is shown (`api/help-live.php`):

  | Short code | Prints |
  |---|---|
  | `{{church}}` | The name of the church |
  | `{{setting:pdf_include_acclamations}}` | The current value of a setting, as a word |
  | `{{list:file-types}}`, `{{list:service-types}}`, `{{list:archive-categories}}` | What this church has set up |
  | `{{list:upload-types}}` | Which file types each archive category accepts |
  | `{{list:dialog-fields:mass}}` | The sections and fields of a dialog (`layouts/mass.json`) as laid out here |

  A list in a paragraph of its own (a blank line above and below) becomes a list or a table.
  Inside a sentence it becomes its entries, for `upload-types` and `dialog-fields` only the
  names of their parts. A setting can only be shown if it is on the list in
  `help/data/settings.json`. Add it there with the label its Settings page shows. Never add
  anything private (addresses, signatures, webhooks, keys). Short codes are not filled in
  inside `title`, `summary`, headings or code.
- Images go in `help/assets/` and are linked as `/help/assets/…`. No real parish data in them.
- Raw HTML in a page is shown as text, not run. Use Markdown.
- American English, second person, present tense. Short sentences. Steps as numbered lists,
  button names in bold.

### Help in the app

The **Help** button in the top bar (`src/core/help-tab.js`) opens a panel with the overview of
the page for the screen on view. The screen is the tab, or the view a module declares:

```js
import { help } from '/src/core/help-tab.js';
help.setView('Settings', 'users');   // the key becomes Settings/users
```

- A module with views of its own calls `help.setView()` where it switches views, and in its
  init for the view it opens on: each load of a tab (a reload too) starts with no view, and a
  load that declares none gets the help of the tab. A tab without views needs nothing.
- Service and archive dialogs carry a "?" in their header (`helpButtonHtml()` in
  `src/core/help-dialog.js`, written by `ModalLayoutRenderer.js`). Its key is
  `dialog:<layout name>`. A layout without a page falls back to the page for `dialog:service`
  or `dialog:archive`. A dialog built some other way gets help by putting
  `helpButtonHtml(name, 'service' | 'archive')` in its header row: the strip opens right under
  that row (`.modal-hd` or `*-detail-header`, otherwise the button's parent), and goes away
  with the dialog.
- The phone app links to the manual: `/help/?screen=mobile:<tab>` leads to the page that names
  that key in `contexts`, or, if none does, to the page for `mobile:dashboard` (the page about
  the phone app). Its tabs and sheets are listed in `mobile/tabs.js` (`MODULES`,
  `SHEETS`). A sheet gets its "?" only when it is on that list.
- **A new tab, Settings page, dialog layout or phone app tab needs a manual page** that names it in `contexts`.
  `scripts/tests/test-help-coverage.mjs` fails otherwise. `help/coverage-todo.json` lists the
  screens that had no page when the manual began. It only shrinks: write the page, then remove
  the screen from the list and lower `MAX_TODO` in the test. Never add to it. (It grew once, when
  the phone app and the two general dialog pages became screens.)

### Notes of a church

Any administrator (including the assistants, whose Admin right has limits) can add a note to any page on the manual website (table `HelpNotes`,
`api/help-notes-lib.php`). It is that church's own text, not part of the repository, and is
shown above the page's text in the manual, in the help inside the app, and to the assistant.

- A note is kept under the address of its page. **When you rename or move a page, add its old
  address to `aliases`**, or the church's note for it is no longer shown (administrators then
  find it under "notes without a page").
- Notes are written only through `api/help.php` and read through `api/help-notes-lib.php` (the
  manual website, `api/help.php`, the assistant), never through `api/db-proxy.php`, which is
  closed for the table in `api/table-acl.php`.
- The help for a screen shows the note of the page that is about that screen. A screen that
  only falls back to the general page does not show that page's note.

### Pictures

The church-app manual takes its screenshots with a script from a made-up parish. OLQA has no
such setup yet, so its pages have no pictures. Never put a screenshot of the real app in the
repository: it shows real names.

### Check it

```
php scripts/tests/test-help-content.php    # every page: front matter, links, overview length
php scripts/tests/test-help-lib.php        # the renderer and its rules
node scripts/tests/test-help-coverage.mjs  # every screen has a page or is still on the to-do list
php scripts/tests/test-help-references.php # button names, settings and lists named in pages exist
php scripts/tests/test-help-notes.php      # notes of a church (needs a database)
scripts/tests/run-all.sh --with-db          # everything, as the nightly deploy runs it
```

Run them on the server in the test folder (PHP is not installed on every machine). `run-all.sh`
alone, without `--with-db`, runs what needs no database and lists the rest as skipped; see
`scripts/README.md` for `PHP=…` and the local `.env`.

### Things that are easy to get wrong

- `help/` is not part of the app version (`version.php`) on purpose: a wording fix must not
  reload every open browser. Do not add it.
- The service worker (`sw.js`) does not cache `/help/`. Pages there depend on who reads them.
- Slugs are only matched against the list of files. Never build a file path from a request.
- The manual must work without rewrite rules: nginx does not read `.htaccess`. That is why a
  page's address is `/help/?p=…`. For the same reason the Markdown sources are only kept from
  being served directly if the web server is told so: `help/content/.htaccess` does it on Apache,
  on nginx it takes `location ^~ /help/content/ { deny all; }` in the server configuration.
