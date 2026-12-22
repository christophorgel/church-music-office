/**
 * /mobile/tabs.js
 * The tabs at the bottom of the phone app. In its own file without imports so that tests can
 * read it (scripts/tests/test-help-coverage.mjs checks that each has a page in the user manual).
 * Absences is not a tab: it opens as a sheet from the Dashboard. A sheet has a "?" too, so it is
 * a screen of its own for the manual, and is listed here. OLQA: Availability was removed on
 * 2026-10-04 (port of kraftbj/church-app #55).
 */

export const MODULES = [
  { key: 'dashboard',    icon: '🏠', label: 'Dashboard' },
  { key: 'services',     icon: '⛪', label: 'Services' },
  // Nur mit Recht „Timesheets" (setzt api/login.php) oder als Admin (04.11.2026)
  { key: 'timesheet',    icon: '🧾', label: 'Timesheet', perm: 'Timesheets' },
  // Übungsseite im Reiter (05.11.2026): nur für Mitglieder/Chorleiter eines Chors mit Übungsseite (profile.PracticeChoirs)
  { key: 'practice',     icon: '🎵', label: 'Practice', needs: 'practice' },
];

export const SHEETS = [
  { key: 'absences', label: 'Absences' },
];
