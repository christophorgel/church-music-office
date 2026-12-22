/**
 * /src/core/tabs.js
 * The tabs of the desktop app: key (also the folder under modules/ and the route), label,
 * the permission that shows it, its group in the sidebar, its icon, and dir when the module
 * lives elsewhere. src/app.js builds the navigation from this list. It lives in its own file
 * without imports so that tests can read it (scripts/tests/test-help-coverage.mjs checks that
 * every tab has a page in the user manual). OLQA: moved here from src/app.js (port of
 * kraftbj/church-app #53).
 */

/** Frühere Tab-Keys (Links in Mails, Lesezeichen, Routen): neuer Key und Pfad. OrganRecitals ging am 18.10.2026 in Concerts auf. */
export const LEGACY_TABS = {
  OrganRecitals: { key: 'Concerts', path: ['series'] },
};

// Reihenfolge im Array = Reihenfolge innerhalb der Gruppe.
export const TABS = [
  { key: 'Dashboard', label: 'Dashboard', permission: 'Dashboard', group: 'home', icon: '🏠' },
  // Liturgy
  { key: 'Services', label: 'Services', permission: 'Services', group: 'liturgy', icon: '⛪' },
  { key: 'Schoolservice', label: 'School Mass', permission: 'Schoolservice', group: 'liturgy', icon: '🎓' },
  { key: 'Choir', label: 'Choirs', permission: 'Choir', group: 'liturgy', icon: '🎵' },
  { key: 'Archive', label: 'Archive', permission: 'Archive', group: 'liturgy', icon: '📚' },
  // Planning
  // Year Calendar ist seit 29.09.2026 in Services aufgegangen (Meetings, Tag-Infos, „Mine“)
  { key: 'AbsencesChoir', label: 'Absences', permission: 'Absences Choir', group: 'planning', icon: '🚫', collapseNav: true },
  { key: 'Todo', label: 'To-Do', permission: 'Todo', group: 'planning', icon: '☑️' },
  // Stundenzettel + Check Requests je Abrechnungszeitraum (api/timesheets.php); Recht 'Timesheets' setzt api/login.php
  { key: 'Timesheets', label: 'Timesheets', permission: 'Timesheets', group: 'planning', icon: '🧾' },
  // Check Requests für ALLE Benutzer (seit 30.09.2026; vorher Reimbursement/Check Request im Budget-Tab)
  { key: 'CheckRequests', label: 'Check Requests', permission: '*', group: 'planning', icon: '💵', dir: 'Settings/CheckRequests' },
  // Budget auf dem Kontenplan der Pfarrei (seit 30.09.2026; das alte Budget ist abgelöst)
  { key: 'Budget', label: 'Budget', permission: 'Budget', group: 'planning', icon: '💰', dir: 'Settings/Budget' },
  { key: 'Warmups', label: 'Warm-ups', permission: 'Warmups', group: 'liturgy', icon: '🎤' },
  // Übungsseite der eigenen Chöre direkt in der App (05.11.2026); Recht 'Practice' setzen login-session-lib/session.php
  // für Mitglieder und Chorleiter eines Chors mit Übungsseite (api/practice-lib.php)
  // href: öffnet die Übungsseite in einem neuen Browser-Tab (Wunsch 05.11.2026, sieht dort besser aus als im Rahmen)
  { key: 'Practice', label: 'Practice', permission: 'Practice', group: 'liturgy', icon: '🎵', dir: 'Settings/Practice', href: '/api/practice-open.php' },
  // More
  { key: 'Privat', label: 'Privat', permission: 'Privat', group: 'more', icon: '🔒' },
  { key: 'OrgChart', label: 'Org Chart', permission: ['OrgChart', 'Admin'], group: 'more', icon: '🌳', dir: 'Settings/OrgChart' },   // Organigramm (api/org-chart.php), ansehen auch ohne Admin
  { key: 'Auditions', label: 'Auditions', permission: 'Admin', group: 'more', icon: '🎤', dir: 'Settings/Auditions' },   // Bewerbungen + CV (api/auditions.php)
  // Konzerte (seit 18.10.2026 ein Menüpunkt): Reiter „Our series" (eigene Orgelkonzert-Reihe, api/organ-recitals.php) und
  // „Rentals" (externe Konzerte / Facility Use, api/concerts.php); jedes Konzert hat einen Dienst vom Typ Concert — nur oberster Admin
  { key: 'Concerts', label: 'Concerts', permission: 'Superuser', group: 'more', icon: '🎼', dir: 'Settings/Concerts' },
  { key: 'Instruments', label: 'Instruments', permission: 'Superuser', group: 'more', icon: '🛠️', dir: 'Settings/Instruments' },   // Instrumenten-Kartei: Stammdaten, Wartungs-/Stimmhistorie, Fälligkeiten, Dokumente (api/instruments-maintenance.php) — nur oberster Admin
  { key: 'Patrons', label: 'Patrons', permission: 'Superuser', group: 'more', icon: '💛', dir: 'Settings/Patrons' },      // Förderer/Spender der Konzerte (api/patrons.php) — nur oberster Admin
  { key: 'Scholars', label: 'Scholars', permission: 'Superuser', group: 'more', icon: '🎓', dir: 'Settings/Scholars' },   // Choral Scholars (api/scholars.php) — nur oberster Admin
  { key: 'Trips', label: 'Trips', permission: 'Superuser', group: 'more', icon: '✈️', dir: 'Settings/Trips' },   // Fortbildungsreisen: Kosten, Belege, Erstattung per Check Request (api/trips.php) — seit 10.11.2026 nur oberster Admin
  { key: 'Prayers', label: 'Prayers', permission: 'Superuser', group: 'more', icon: '🙏', dir: 'Settings/Prayers' },    // Gebete zur Probeneröffnung (api/prayers.php) — seit 15.10.2026 nur oberster Admin
  { key: 'EmployeeDatabase', label: 'Employee Database', permission: 'Superuser', group: 'more', icon: '📊', dir: 'Settings/EmployeeDatabase' },   // Excel-Vorlage „Music Employee Database" der Verwaltung (api/employee-database.php) — nur oberster Admin
  { key: 'ChoirTraditions', label: 'Choir Traditions', permission: 'Superuser', group: 'more', icon: '🎉', dir: 'Settings/ChoirTraditions' },   // Was es beim Chor jedes Jahr gibt — Erinnerungsliste (api/choir-traditions.php) — nur oberster Admin
  { key: 'ScoreImport', label: 'Score Import', permission: 'Superuser', group: 'more', icon: '🎹', dir: 'Settings/ScoreImport' },   // PDF → Notenerkennung + KI-Textprüfung → MusicXML und Dorico-Datei aus der Hymn-Vorlage (api/score-import.php) — nur oberster Admin
  { key: 'Vault', label: 'Passwords', permission: 'Vault', group: 'more', icon: '🔐', dir: 'Settings/Vault' },   // Passwort-Tresor, Ende-zu-Ende (api/vault.php, 15.12.2026) — oberster Admin + freigeschaltete Personen
  { key: 'Insights', label: 'Insights', permission: 'Admin', group: 'more', icon: '📈', dir: 'Settings/Insights' },
  { key: 'Settings', label: 'Settings', permission: 'Settings', group: 'more', icon: '⚙️' }
];
