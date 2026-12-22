# scripts/

Command-line scripts of OLQA Music. Run PHP scripts on the server with `/opt/plesk/php/8.3/bin/php`
from the checkout they belong to (test or live); they read the instance's `.env` through
`api/env-loader.php`. All scripts refuse to run from the web.

## Scheduled on the server (crontab of the live checkout, times in Europe/Berlin)

| Time | Script | What it does |
|---|---|---|
| 04:55 | `housekeeping-cron.php` | Daily cleanup: expired share links, old temporary PDFs and caches, choir memberships past their end date, old reminders. |
| 18:00 | `payroll-reminder-cron.php` | Payroll reminder email; sends only when switched on in Settings → Automations and today is the sending day. `--preview`, `--date=YYYY-MM-DD`. |
| hourly :05 | `rehearsal-folders-cron.php` | Folder to-dos for the assistant (`license_todo_user`) for the choir's rehearsals (`api/rehearsal-folders-lib.php`): "Guest folders (N)" while subs/guest singers are entered for a rehearsal in the next 7 days (also updated right after saving musicians/attendance), and on the rehearsal day from 6 AM parish time "Pianist folder" with a PDF of the order of pieces (`pdftools/list-pdf.mjs`), replaced while the to-do is open and the order changes. |

Cron runs on the server clock. Jobs that work by the parish day must run after midnight in the
parish (`church_today()`); for Austin that is 07:00 Berlin or later. See AGENTS.md "Dates and times".

## Cron jobs that exist but are not scheduled

Whether these run is an open decision (crontab comment: "off until approved").

| Script | What it would do |
|---|---|
| `automation-cron.php` | Creates the automation drafts (Settings → Automations): One & Done invitations, thank-you emails. The "Invite One & Done" button in the service dialog uses `api/automation-lib.php` directly and works without the cron. |
| `email-digest-cron.php` (+ `lib/email-digest-lib.php`) | Weekly digest for section leaders, Sunday 8 PM parish time. Meant to run hourly; it sends once a week at the first run at or after that hour (`church_cron_due()`) and remembers the send in AppConfig `email_digest_last_sent`. `--now` sends at once. |
| `deactivate-expired-users-cron.php` | Deactivates users whose `AktivBis` has passed. Must run after midnight in the parish. |
| `timesheets-cron.php` | Fills the timesheets of the running pay period; "timesheet ready" notices only when switched on in Settings → Payroll & Timesheets. |

## Maintenance and migrations

| Script | Use |
|---|---|
| `migrate.php` | Applies the pending `migrations/*.sql` in file order and records them in `_schema_migrations`. `--status`, `--dry-run`, `--baseline`. Run from the test checkout after a pull (the deploy runs it on live). |
| `dump-schema.sh` | Rewrites `data/schema.sql` from the live database (structure only, no AUTO_INCREMENT counters). Run after a migration and commit the result. |

## Tools (run by hand)

| Script | Use |
|---|---|
| `attach-recording.php` | Attaches a recording (file or link) to a work in the archive. |
| `shrink-scans.php` (+ `pdftools/`, `lib/score-prepare-lib.php`) | Shrinks large scanned PDFs with Ghostscript; the same code runs during "Add to archive" (`spCompress` in `api/archive-import.php`). `pdftools/` holds the Node pdf-lib helpers (`npm install` there). |
| `cleanup-drive-incoming.php` | Removes leftovers from the Drive incoming folder after imports. Candidate for the housekeeping cron. |
| `fetch-usccb-readings.php` | Fetches the readings of a liturgical year from USCCB into `LiturgicalCalendar`; useful once a year. |
| `license-credits-extract.php` | Batch: lets the assistant extract the copyright line of score PDFs into `Works` (license reporting). Runs by hand in batches. |

## Tests

`scripts/tests/` holds the tests, one file each, run with `php` or `node`. `scripts/tests/run-all.sh`
runs them all and ends with exit code 1 when one is red (a process that exits with a code other than
0, or output that reports a failure). The ones most changes need are listed in AGENTS.md.
`scripts/help/` holds the helpers of the manual.

```
scripts/tests/run-all.sh                     # every test that runs without a database
scripts/tests/run-all.sh --with-db           # also the tests that need the instance .env (on the server)
PHP=/opt/plesk/php/8.3/bin/php scripts/tests/run-all.sh --with-db   # on the server: the app PHP, not /usr/bin/php
```

- One line per test: `ok` / `FAIL` / `skip`, the file, and the test's own last line; a red test is
  followed by the lines that name its failures; a summary at the end.
- A test needs the database when its file calls `getDB()` or `appStartUserSession()`, or says
  `needs-database` in a comment (`test-ai-tools.php`: the database use is inside `api/ai-tools.php`).
  Without `--with-db` such a test is listed as `skip … (needs database)`.
- `PHP=…` names the PHP binary; the runner also puts it in front of the PATH as `php`, for the tests
  that start PHP themselves (`test-help-coverage.mjs`, `test-ws-token.mjs`, `test-rituals.php`).
- Locally without an instance `.env`: `APP_SECRETS_PATH=/path/to/minimal.env` with `APP_TIMEZONE`,
  `APP_DB_TIMEZONE`, `APP_NAME`, `APP_URL` and `AUTH_SECRET` is enough for the database-free tests.
- The nightly deploy runs `run-all.sh --with-db` after the PHP syntax check and before the migrations,
  and rolls the code back when it fails. The database tests write their rows inside transactions that
  are rolled back, or remove them at the end (`test-save-conflict.php` on `Works`, `test-help-notes.php`
  through a local `php -S`).

## Removed on 18.10.2026

The one-off migration, import, backfill and research scripts of the Ninox and St. Ignatius era
(`migrate-042/043`, `migrate-liturgical-year`, `import-pacific-chorale`, `import-patrons-xlsx`,
`backfill-*`, `fill-*`, `map-psalms-to-sundays`, `slice-graduale-chants`, `proper-occasions-ai`,
`readings-overview-backfill`, `hymn-composer-research` + lib, `composer-dates-research`,
`hymn-credits-extract`, `relink-drive-ids`, `opus-cleanup`, `generate-schema`, `test-sql-client`,
`test-week-calc`) had done their work and were deleted. `parish-calendar-cron.php` went too: it
loaded the St. Ignatius calendar; the scan in Settings → General now reads the feed from
`PARISH_CALENDAR_ICS_URL` and does nothing without it.
