# Datenbank-Migrationen

## Wie das Schema aufgebaut ist

Die DB entsteht aus **zwei** Teilen:

1. **Basis-Schema** — `data/schema.sql` (Voll-Struktur aller ~75 Tabellen, ohne Daten).
   Enthält die Kern-Tabellen (Benutzer, Dienste, Works, Files, Category …), die
   ursprünglich NICHT per nummerierter Migration angelegt wurden.
2. **Migrationen** — `migrations/NNN-*.sql`, inkrementelle Änderungen *auf* dem
   Basis-Schema (ALTER TABLE, neue Tabellen, Referenzdaten).

> Die Migrationen allein bauen KEINE lauffähige DB — sie setzen das Basis-Schema voraus.

## Neuen Tenant provisionieren

```bash
mysql <tenant_db> < data/schema.sql          # 1. Voll-Schema
php scripts/migrate.php --baseline           # 2. alle aktuellen Migrationen als applied markieren
```
Das Basis-Schema enthält bereits alle bis heute erfolgten Migrations-Änderungen,
deshalb `--baseline` (markieren) statt Replay — sonst Doppel-Anwendung.

## Laufender Betrieb (neue Migration)

1. Neue Datei `migrations/NNN-beschreibung.sql` (idempotent wo möglich:
   `ADD COLUMN IF NOT EXISTS`, `CREATE TABLE IF NOT EXISTS`).
2. Anwenden: `php scripts/migrate.php` — fährt nur noch nicht angewandte Migrationen.
3. Status/Vorschau: `php scripts/migrate.php --status` · `--dry-run`.
4. Basis-Schema aktuell halten (nach größeren Änderungen):
   `mysqldump --no-data --no-tablespaces church_app > data/schema.sql`.

## Ausstehende Migrationen sperren die App

Solange eine Datei in `migrations/` noch nicht angewandt ist, lässt die App nur Admins hinein
und zeigt ihnen, welche Migrationen fehlen (`api/migration-status.php`, geprüft in `login.php`
und `session.php`). Alle anderen sehen „The app is being updated" und kommen nach dem Lauf
ohne neue Anmeldung wieder hinein. Beim Deploy also: Code ausrollen, dann gleich
`php scripts/migrate.php`.

**OLQA:** Migrationen nur über `php scripts/migrate.php` anwenden, nie von Hand per SQL — eine
von Hand angewandte Migration bleibt „pending" und sperrt sonst alle Nicht-Admins aus. Ablauf:
neue Datei in olqa-test anlegen, `--status` prüfen, `migrate.php` laufen lassen (die DB ist mit
Live geteilt), dann committen. `deploy-live.sh` führt `migrate.php` im Live-Ordner ebenfalls aus.

Ist noch gar keine Migration als angewandt vermerkt (`_schema_migrations` fehlt oder ist leer),
gilt die Datenbank als nie erfasst. Der Admin bekommt dann beide Befehle genannt:
`php scripts/migrate.php --baseline`, wenn das Schema schon aktuell ist (frisch aus einem
aktuellen `data/schema.sql`), sonst den normalen Lauf. `--baseline` führt nichts aus. Fehlt dem
Schema eine Migration, bleibt sie danach unbemerkt aus.

## Runner (`scripts/migrate.php`)

- Tracking-Tabelle **`_schema_migrations`** (Version = voller Dateiname ohne `.sql`,
  Checksum, applied_at). Doppelte Nummern (033-a/033-b, 034-a/034-b) sind dadurch
  kollisionsfrei — kein Umbenennen nötig.
- Idempotent: bereits angewandte Migrationen werden übersprungen; Checksum-Drift
  wird gewarnt.
- Reine `.sql`-Dateien (mehrere Statements per `;` getrennt, `--`-Kommentare ignoriert).

## Hinweise

- Angewandte Migration nie nachträglich ändern → stattdessen neue Migration.
- Daten-Migrationen mit PHP-Logik (z.B. `scripts/migrate-041/042-*.php`) sind
  Einmal-Läufe für Bestandsdaten und NICHT Teil des Provisioning-Rezepts.
