/**
 * /modules/Settings/settings-pages.js
 * The pages of Settings, in their groups: key (the route #/Settings/<key>), title, one-line
 * description and search keywords. SettingsHome.js shows them as the Settings start page and
 * Settings.js builds the navigation from them. In its own file without imports so that tests can
 * read it (scripts/tests/test-help-coverage.mjs checks that every page has a page in the user manual).
 * OLQA: moved here from SettingsHome.js (port of kraftbj/church-app #53).
 */

export const SETTINGS_GROUPS = [
    { key: 'organization', label: 'Organization', tint: 'blue', pages: [
        { key: 'general', title: 'General', desc: 'Church details, contacts and PDF options',
          keywords: 'church parish contacts music director admin email pdf wedding voice colors school' },
        { key: 'users', title: 'Users', desc: 'Accounts, roles, access rights and fees',
          keywords: 'people accounts permissions roles fees cantor organist section leader staff choir members password' },
        { key: 'emails', title: 'Email Templates', desc: 'Wording of emails to cantors, organists and choirs',
          keywords: 'mail subject body schedule stipend substitute room funeral wedding' },
        { key: 'mail', title: 'Email Sending', desc: 'The account the app sends email from',
          keywords: 'gmail google smtp microsoft outlook office 365 sender from connect oauth app password test email' },
        { key: 'automation', title: 'Automations', desc: 'Automatic emails waiting for your approval',
          keywords: 'drafts approve reminders thank you payroll rehearsal one and done' },
        { key: 'timesheets', title: 'Payroll & Timesheets', desc: 'Pay periods, event codes, rates and timesheet emails',
          keywords: 'payroll timesheet time sheet pay period check request event code rate hourly signature accounting adp exempt' },
        { key: 'accounts', title: 'Chart of Accounts', desc: 'Parish account numbers for budget, payroll and check requests',
          keywords: 'account accounts acct number chart finance budget 6408 class code' },
    ]},
    { key: 'services', label: 'Services', tint: 'purple', pages: [
        { key: 'servicetypes', title: 'Service Types', desc: 'Kinds of services and rehearsals and their forms',
          keywords: 'mass rehearsal funeral wedding concert vespers lauds tenebrae form layout' },
        { key: 'servicetemplates', title: 'Recurring Services', desc: 'Rules that generate the service plan',
          keywords: 'templates generate plan weekly sunday vigil ordo holy week christmas' },
        { key: 'verse', title: 'Liturgical Calendar', desc: 'Feasts, readings and gospel acclamation verses',
          keywords: 'feasts readings psalm gospel acclamation verse season rank color ordo' },
    ]},
    { key: 'library', label: 'Library', tint: 'green', pages: [
        { key: 'archivetypes', title: 'Archive Types', desc: 'Categories of the music archive and their forms',
          keywords: 'categories library music archive works form layout' },
        { key: 'hymnals', title: 'Hymnals', desc: 'Hymnals and OneLicense reporting',
          keywords: 'hymnal gesangbuch onelicense license report copyright' },
    ]},
    { key: 'advanced', label: 'Advanced', tint: 'slate', pages: [
        { key: 'modalbuilder', title: 'Modal Builder', desc: 'Layout of the service and archive detail forms',
          keywords: 'layout fields form editor modal' },
    ]},
];
