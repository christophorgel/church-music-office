/**
 * scripts/tests/test-time-rules.mjs
 * Days and times are the parish's (APP_TIMEZONE), always and everywhere (AGENTS.md, "Dates and
 * times"). This test fails on code that asks the browser, PHP or the database for a zone of their
 * own instead of going through the parish helpers: src/core/parish-time.js in the browser, the
 * church_* functions in api/env-loader.php on the server.
 *
 * A line that is right as it is says why with a comment on it: `parish-time-ok: <reason>`.
 * scripts/tests/time-rules-todo.json lists the files that broke the rules when the check began,
 * with how many lines. It only shrinks: fix a file, then lower or remove its entry.
 *
 * Run: node scripts/tests/test-time-rules.mjs
 *        --list     print every line that still breaks the rules
 *        --counts   print the count per file as JSON (what time-rules-todo.json would hold)
 *        --update   lower the counts in time-rules-todo.json to what is left (never raises one)
 */

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../..');
const todoFile = resolve(here, 'time-rules-todo.json');

// Browser code: everything that runs in the app, the phone app and the dialogs.
const JS_RULES = [
    [/\.(getFullYear|getMonth|getDate|getDay|getHours|getMinutes|getSeconds)\(/, 'reads a Date in the browser\'s zone: parishNow() / the day helpers'],
    [/\.(setFullYear|setMonth|setDate|setHours|setMinutes)\(/, 'moves a Date in the browser\'s zone: addDays() / addMonths()'],
    [/\b(getUTC\w+|setUTC\w+)\(|Date\.UTC\(/, 'a day as midnight UTC: days are \'YYYY-MM-DD\' strings'],
    [/\.toLocale(Date|Time)String\(/, 'formats a Date: formatDay() for days, formatInstant() for moments'],
    [/\.toLocaleString\([^)]*\b(month|weekday|hour|timeZone)\b/, 'formats a Date: formatInstant()'],
    [/\.toISOString\(\)/, 'the UTC day or moment of a Date: parishToday() / instantDay()'],
    [/new Date\(\s*[^)\s]|\bDate\.parse\(|\.valueAsDate\b/, 'parses a date: parseDay() for days, parseInstant() for moments'],
    [/\.getTimezoneOffset\(|\.toDateString\(|Intl\.DateTimeFormat\(/, 'a zone of its own: the helpers in parish-time.js'],
];

// Server code: PHP's default zone (UTC) is not the parish's, and SQL's days are not either.
const PHP_RULES = [
    [/(?<![\w>$:\\])date\(/, 'PHP\'s default zone: church_now() / church_today() / church_utc_stamp()'],
    [/\bgmdate\(/, 'church_utc_stamp() for moments, church_today() for days'],
    [/\b(strtotime|mktime)\(/, 'PHP\'s default zone: church_parse_instant() / church_now()->modify()'],
    [/new \\?DateTime(Immutable)?\((?!.*(DateTimeZone|church_tz))|\bdate_create(_immutable)?\((?!.*(DateTimeZone|church_tz))|DateTime(Immutable)?::createFromFormat\((?!.*(DateTimeZone|church_tz))/,
        'no zone given: church_now() or new DateTimeImmutable(…, church_tz())'],
    [/\b(CURDATE|CURTIME)\(\)|(?<![$\w'"])CURRENT_DATE\b|DATE\(\s*NOW\(\)\s*\)/i, 'the database\'s day: church_today() as a parameter'],
    [/\bdate_default_timezone_set\(/, 'only api/env-loader.php sets PHP\'s zone'],
];

const EXEMPT = new Set([
    'src/core/parish-time.js',   // the one place the browser's Date meets the parish zone
    'api/env-loader.php',        // the server's helpers
    'api/lib/Parsedown.php',     // third-party
]);

const OK_MARK = /parish-time-ok:\s*\S/;

function files() {
    const out = execFileSync('git', ['ls-files', '-co', '--exclude-standard', 'src', 'modules', 'modale', 'mobile', 'api', 'scripts', 'help', 'wedding', 'practice', 'index.php', 'reset-password.php', 'version.php'], { cwd: root, encoding: 'utf8' });
    return out.split('\n').filter(f => /\.(js|mjs|php)$/.test(f) && !f.startsWith('scripts/tests/') && !EXEMPT.has(f));
}

// Comments do not count (a line that only explains the old way is fine), strings do.
function codeOf(line, php) {
    const t = line.trim();
    if (t.startsWith('//') || t.startsWith('*') || t.startsWith('/*') || (php && t.startsWith('#'))) return '';
    return line.replace(/\s\/\/\s.*$/, '');
}

/** Why the line breaks the rules, or null. */
function ruleBroken(line, php) {
    if (OK_MARK.test(line)) return null;
    const code = codeOf(line, php);
    if (!code) return null;
    for (const [re, why] of php ? PHP_RULES : JS_RULES) if (re.test(code)) return why;
    return null;
}

function violations(file) {
    const php = file.endsWith('.php');
    const found = [];
    readFileSync(resolve(root, file), 'utf8').split('\n').forEach((line, i) => {
        const why = ruleBroken(line, php);
        if (why) found.push({ line: i + 1, text: line.trim().slice(0, 140), why });
    });
    return found;
}

// The rules themselves: lines they must and must not catch
const SAMPLES = [
    ['const d = new Date(); d.getDate();', false, true],
    ["new Date('2026-10-18')", false, true],
    ['new Date()', false, false],
    ['Date.now() - start', false, false],
    ['x.toISOString().slice(0, 10)', false, true],
    ["d.toLocaleDateString('en-US', { month: 'short' })", false, true],
    ['(1234.5).toLocaleString()', false, false],
    ['Date.parse(s)', false, true],
    ['input.valueAsDate', false, true],
    ['parishToday()', false, false],
    ['const t = x.getTime();   // parish-time-ok: a duration', false, false],
    ['// d.getDate() in a comment', false, false],
    ["date('Y-m-d')", true, true],
    ["gmdate('Ymd')", true, true],
    ["$d->format('Y-m-d')", true, false],
    ['church_today()', true, false],
    ["new DateTimeImmutable('now')", true, true],
    ["new DateTimeImmutable($day . ' 00:00', church_tz())", true, false],
    ["new DateTimeImmutable(sprintf('%s', $x), new DateTimeZone('UTC'))", true, false],
    ["DateTime::createFromFormat('Y-m-d', $s)", true, true],
    ['date_create($s)', true, true],
    ['WHERE Datum >= CURDATE()', true, true],
    ['WHERE ts > NOW() - INTERVAL 1 HOUR', true, false],
    ['d.setHours(0, 0, 0, 0)', false, true],
    ['Date.UTC(y, m - 1, d)', false, true],
    ['d.getUTCDay()', false, true],
    ['d.getTimezoneOffset()', false, true],
    ['d.toDateString()', false, true],
    ["new Intl.DateTimeFormat('en-US', { month: 'long' })", false, true],
    ['$t = strtotime($d);', true, true],
    ['mktime(0, 0, 0, $m, 1, $y)', true, true],
    ['WHERE Day = CURRENT_DATE', true, true],
    ['$current_date = $row[0];', true, false],
    ['DATE(NOW())', true, true],
    ["date_default_timezone_set('UTC');", true, true],
    ["new \\DateTime('now')", true, true],
    ['date_create_immutable($s)', true, true],
];

let todo = JSON.parse(readFileSync(todoFile, 'utf8')).files;
const actual = {};
for (const f of files()) {
    const v = violations(f);
    if (v.length) actual[f] = v;
}

if (process.argv.includes('--list')) {
    for (const [f, v] of Object.entries(actual)) for (const x of v) console.log(`${f}:${x.line}  ${x.text}\n    → ${x.why}`);
}
if (process.argv.includes('--counts')) {
    console.log(JSON.stringify(Object.fromEntries(Object.entries(actual).map(([f, v]) => [f, v.length])), null, 4));
    process.exit(0);
}

if (process.argv.includes('--update')) {
    const data = JSON.parse(readFileSync(todoFile, 'utf8'));
    for (const [f, n] of Object.entries(data.files)) {
        const now = Math.min(n, actual[f]?.length ?? 0);
        if (now) data.files[f] = now; else delete data.files[f];
    }
    writeFileSync(todoFile, JSON.stringify(data, null, 4) + '\n');
    todo = data.files;
}

let passed = 0;
const problems = [];
for (const [line, php, broken] of SAMPLES) {
    if (Boolean(ruleBroken(line, php)) !== broken) problems.push(`the rules ${broken ? 'miss' : 'wrongly catch'}: ${line}`);
}
for (const [f, v] of Object.entries(actual)) {
    const allowed = todo[f] ?? 0;
    if (v.length > allowed) {
        problems.push(`${f}: ${v.length} line(s) break the time rules${allowed ? ` (listed: ${allowed})` : ''}:\n`
            + v.map(x => `    ${f}:${x.line}  ${x.text}\n      → ${x.why}`).join('\n'));
    }
}
for (const [f, n] of Object.entries(todo)) {
    const now = actual[f]?.length ?? 0;
    if (now < n) problems.push(`${f}: down to ${now} from ${n}. Lower it in scripts/tests/time-rules-todo.json${now ? '' : ' (remove the entry)'}.`);
}

try {
    assert.deepEqual(problems, []);
    passed++;
    console.log(`  ok - no new date code outside the parish helpers (${Object.keys(todo).length} files still listed)`);
} catch {
    console.log(problems.map(p => `FAIL ${p}`).join('\n'));
    process.exit(1);
}
console.log(`\n${passed} passed`);
