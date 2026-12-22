# Church Music Office

A self-hosted web app for the music office of a parish: service planning, choirs, a practice
page for choir members, a music archive with scores on Google Drive, to-do lists, timesheets and
check requests, a budget on the parish's chart of accounts, a wedding portal for couples, and the
director's own areas (concerts, organ recitals, patrons, scholars, prayers, choir traditions).

It grew out of daily use in two Catholic parishes in the United States and is published here as an
**early test release**: the code runs in production, but it is not yet packaged for other
parishes. Expect parish-specific assumptions, German comments in the code, and missing
installation help. Issues and questions are welcome.

How to work in the repository is in `AGENTS.md`; the design system is in `DESIGN.md`; the user
manual is at `/help/` (sources in `help/content/`).

## Stack

| Layer | Technology |
|---|---|
| Backend | PHP 8.3 without a framework, MariaDB via PDO (`api/db.php`) |
| Frontend | Vanilla JavaScript ES modules, no build step, one folder per tab, PWA (`sw.js`, `manifest.php`) |
| Realtime | Node.js socket.io server `src/server/ws-server.js` on loopback port **3010** (`CHURCH_WS_PORT`), nginx proxies `/church-ws/` |
| Assistant | Claude via AWS Bedrock (`api/claude-service.php`, `api/ai-tools.php`) |
| Files | Google Drive for scores and recordings (`api/DriveClient.php`); `uploads/` for everything else |
| Mail | Gmail API, Microsoft 365 (Graph) or SMTP, chosen in Settings → Email Sending |

## Architecture in short

```
Browser → index.php → src/app.js (tabs from src/core/tabs.js, modules loaded on demand)
             ↓ reads and writes
        api/db-proxy.php → api/sql-client.php → MariaDB
        (session, CSRF, rate limit, table rights in api/table-acl.php)
             ↓ after a write
        api/ws-notify.php → ws-server.js → every open browser reloads the table
```

- Every table read or write goes through `api/db-proxy.php`. Endpoints that write with PDO
  themselves call `wsNotify()`.
- A tab is `modules/<Name>/<Name>.php` (markup), `.js` (default export = init) and `.css`; some
  live under `modules/Settings/<Name>/` and are listed with `dir` in `src/core/tabs.js`.
- Service and archive dialogs are built from `layouts/*.json` by `src/core/ModalLayoutRenderer.js`
  with behaviors from `src/core/ModalBehaviors.js` and `src/core/behaviors/`.
- Rights are TINYINT columns on `Benutzer`, mapped in `api/login.php` (web) and
  `api/app-auth-helper.php` (iPad app, bearer token).

## Tabs (`src/core/tabs.js`)

Dashboard · Services · School Mass · Choirs · Archive · Warm-ups · Absences · To-Do · Timesheets ·
Check Requests · Budget · Privat · Org Chart · Auditions · Concerts · Organ Recitals · Patrons ·
Scholars · Prayers · Choir Traditions · Insights · Settings. The phone app for choir members is
`mobile/`, the public practice page `practice/`, the wedding portal `wedding/`.

## Setup

1. **Requirements:** PHP ≥ 8.3 with Imagick and Ghostscript (`gs`) on the server, MariaDB,
   Node ≥ 18, Composer. The web server must proxy `/church-ws/` to the socket server.
2. **Secrets:** the `.env` lives outside the web root in `<home>/.secrets-<app folder>/.env`
   (for example `~/.secrets-music.example.org/.env`). `api/env-loader.php` refuses to start
   without it. `.env.example` lists every key with its purpose. Never commit the real file.
3. **Dependencies:** `composer install` in the root and `npm install` in `src/server/`.
4. **Soundfonts:** `assets/soundfonts/` (about 3 MB of WebAudioFont instruments for the practice
   player, `src/components/PracticePlayer.js`) is not in the repository; download the
   instruments from the WebAudioFont project. The small browser libraries it needs
   (`src/vendor/`: Sortable.min.js, WebAudioFontPlayer.js, Midi.js) are in the repository.
5. **Database:** `data/schema.sql` is the structure of the live database, written by
   `scripts/dump-schema.sh`; later changes go into `migrations/*.sql`, applied in file order by `scripts/migrate.php`
   (`_schema_migrations` tracks what ran). This release starts from the schema alone.
6. **Socket server:** `node src/server/ws-server.js` (systemd unit on the server, loopback only;
   `WS_BIND_HOST=0.0.0.0` only in a container).

## Cron jobs

| Job | What |
|---|---|
| `scripts/housekeeping-cron.php` | daily cleanup |
| `scripts/payroll-reminder-cron.php` | payroll reminder (sends only when switched on in Settings) |

`scripts/README.md` describes every script, including the optional cron jobs.

## Not in the repository

`uploads/`, `scores/`, `backups/`, `logs/`, `vendor/`, `node_modules/`, `assets/soundfonts/`,
`.env` (see `.gitignore`).

## Further reading

- `AGENTS.md` — rules for working in this repository (time zones, the manual, deploy)
- `DESIGN.md` — the design system

## Fonts and logos

No parish logo is included; set `APP_LOGO` in the `.env`. The verse editor uses Adobe Caslon Pro
when it is installed on the reader's computer and falls back to a system serif otherwise; the font
file is not part of the repository.

## License

GNU Affero General Public License v3.0 or later, see `LICENSE`. Bundled third-party code keeps its
own license (`src/vendor/`).
