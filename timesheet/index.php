<?php
/**
 * /timesheet/index.php — Eigene Timesheet-Seite über den persönlichen Link (19.11.2026).
 *
 * Aufruf nur mit ?k=<Token> aus der Mail („Send link“ des Music Directors oder Payroll-Erinnerung). KEIN Login,
 * KEINE Session, kein App-Menü: die Seite zeigt nur den einen Zettel der Person — Einträge prüfen, ergänzen,
 * streichen und unterschreiben. Daten und Schritte über /timesheet/api.php mit demselben Token.
 * Für Suchmaschinen gesperrt, kein Referrer, kein Caching.
 */
declare(strict_types=1);

header('X-Robots-Tag: noindex, nofollow, noarchive');
header('Referrer-Policy: no-referrer');
header('Cache-Control: no-store');
header('X-Content-Type-Options: nosniff');
header('X-Frame-Options: SAMEORIGIN');
header("Content-Security-Policy: default-src 'self'; img-src 'self' data:; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'");

require_once __DIR__ . '/../api/env-loader.php';
require_once __DIR__ . '/../api/db.php';
require_once __DIR__ . '/../api/timesheets-lib.php';
require_once __DIR__ . '/../api/rate-limiter.php';

$e = fn($v) => htmlspecialchars((string)$v, ENT_QUOTES, 'UTF-8');
$C = church_identity();

/** Markenfarbe und Logo der Instanz (wie /practice/). */
function tpBrand(): array {
    $hex = '';
    if (preg_match('/^#?([0-9a-f]{6})$/i', trim((string)($_ENV['APP_BRAND_COLOR'] ?? '')), $m)) $hex = '#' . strtoupper($m[1]);
    $logo = trim((string)($_ENV['APP_LOGO'] ?? ''));
    if ($logo !== '' && (!preg_match('#^/[A-Za-z0-9_./-]+$#', $logo) || !is_file(__DIR__ . '/..' . $logo))) $logo = '';
    return ['css' => $hex !== '' ? "<style>:root{--brand:$hex}</style>" : '', 'logo' => $logo];
}
$B = tpBrand();

function tpPage(int $code, string $title, string $msg, array $C, array $B): never {
    http_response_code($code);
    header('Content-Type: text/html; charset=UTF-8');
    $e = fn($v) => htmlspecialchars((string)$v, ENT_QUOTES, 'UTF-8');
    echo '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><title>'
        . $e($title) . '</title><link rel="stylesheet" href="timesheet.css?v=1">' . $B['css'] . '</head><body>'
        . '<main class="tp-card tp-center">' . ($B['logo'] ? '<img class="tp-logo" src="' . $e($B['logo']) . '" alt="' . $e($C['full']) . '">' : '<div class="tp-parish">' . $e($C['full']) . '</div>')
        . '<h1>' . $e($title) . '</h1><p>' . $e($msg) . '</p></main></body></html>';
    exit;
}

$token = (string)($_GET['k'] ?? '');
$limiter = new RateLimiter();
$rid = $limiter->getIdentifier('timesheet-page');
if (!$limiter->check($rid)['allowed']) tpPage(429, 'Too many attempts', 'Please wait a few minutes and try again.', $C, $B);

try {
    $pdo = getDB();
    $r = tsPublicResolve($pdo, $token);
    if (!$r['ok']) {
        if ($r['why'] === 'submitted') tpPage(410, 'Already submitted', 'Thank you — your timesheet has already been submitted.', $C, $B);
        if ($r['why'] === 'expired') tpPage(410, 'This link has expired', 'Please ask the music office for a new link.', $C, $B);
        if ($r['why'] === 'inactive') tpPage(403, 'Account not active', 'Please contact the music office.', $C, $B);
        if ($r['why'] === 'nosheet') tpPage(404, 'No timesheet', 'There is no timesheet for you in this pay period. Please contact the music office.', $C, $B);
        $limiter->recordFailure($rid);
        tpPage(404, 'Link not valid', 'This link is not valid. Please use the link from your latest email.', $C, $B);
    }
    $view = tsPublicView($pdo, $r);
    $pdo->prepare("UPDATE TimesheetLinks SET UseCount = UseCount + 1, LastUsedAt = NOW() WHERE id = ?")->execute([$r['linkId']]);
} catch (Throwable $ex) {
    error_log('[timesheet/index.php] ' . get_class($ex) . ': ' . $ex->getMessage() . ' in ' . $ex->getFile() . ':' . $ex->getLine());
    tpPage(500, 'Something went wrong', 'Please try again in a moment.', $C, $B);
}

$abbr = trim((string)($_ENV['APP_CHURCH_ABBR'] ?? '')) ?: implode('', array_map(fn($w) => $w[0], array_filter(preg_split('/\s+/', (string)$C['name']), fn($w) => $w !== '' && ctype_upper($w[0]))));
$boot = json_encode(['k' => $token, 'view' => $view, 'abbr' => $abbr], JSON_HEX_TAG | JSON_HEX_AMP | JSON_HEX_APOS | JSON_HEX_QUOT | JSON_UNESCAPED_UNICODE);
header('Content-Type: text/html; charset=UTF-8');
?><!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow">
<title><?= $e($abbr) ?> Timesheet</title>
<link rel="stylesheet" href="timesheet.css?v=1">
<?= $B['css'] ?>
</head>
<body>
<header class="tp-head">
    <?= $B['logo'] ? '<img class="tp-logo" src="' . $e($B['logo']) . '" alt="' . $e($C['full']) . '">' : '<div class="tp-parish">' . $e($C['full']) . '</div>' ?>
</header>
<main id="app" class="tp-main"></main>
<script type="application/json" id="tp-boot"><?= $boot ?></script>
<script type="module">
import { SignaturePad } from '/src/components/SignaturePad.js';

const BOOT = JSON.parse(document.getElementById('tp-boot').textContent);
let V = BOOT.view;
let editing = null;      // Zeilen-ID, 'new' oder null
let busy = false;
let pad = null;
const app = document.getElementById('app');

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = (n) => n == null ? '' : '$' + Number(n).toFixed(2);
const day = (iso) => { if (!iso) return ''; const [y, m, d] = iso.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' }); };
const clock = (t) => { if (!t) return ''; const [h, m] = t.split(':').map(Number); return `${((h + 11) % 12) + 1}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`; };

async function call(action, extra = {}) {
    if (busy) return;
    busy = true;
    try {
        const res = await fetch('api.php', { method: 'POST', headers: { 'Content-Type': 'application/json' }, cache: 'no-store',
            body: JSON.stringify({ k: BOOT.k, action, ...extra }) });
        const d = await res.json().catch(() => ({}));
        if (!res.ok || !d.success) throw new Error(d.error || 'Something went wrong.');
        V = d.view;
        editing = null;
        render();
        return true;
    } catch (err) {
        toast(err.message, true);
        return false;
    } finally { busy = false; }
}

function toast(msg, bad = false) {
    const t = document.createElement('div');
    t.className = 'tp-toast' + (bad ? ' bad' : '');
    t.textContent = msg;
    document.body.appendChild(t);
    setTimeout(() => t.remove(), bad ? 6000 : 3000);
}

function lineForm(l) {
    const codes = V.codes.map(c => `<option value="${esc(c.code)}" ${l && l.code === c.code ? 'selected' : ''}>${esc(c.label)}</option>`).join('');
    return `<form class="tp-form" data-line="${l ? l.id : 'new'}">
        <div class="tp-grid">
            <label>Date<input type="date" name="EventDate" required min="${V.start}" max="${V.end}" value="${esc(l?.date || '')}"></label>
            <label class="wide">Event<input name="EventName" required maxlength="255" value="${esc(l?.event || '')}" placeholder="e.g. Sunday Mass 10:15"></label>
            <label class="wide">Type<select name="Code" required>${l ? '' : '<option value="">Choose…</option>'}${codes}</select></label>
            <label>Start<input type="time" name="StartTime" required value="${esc(l?.start || '')}"></label>
            <label>End<input type="time" name="EndTime" required value="${esc(l?.end || '')}"></label>
            <label class="wide">Note (optional)<input name="Note" maxlength="500" value="${esc(l?.note || '')}"></label>
            <label class="wide tp-check"><input type="hidden" name="Sick" value="0"><input type="checkbox" name="Sick" value="1" ${l?.sick ? 'checked' : ''}> Sick leave</label>
        </div>
        <div class="tp-actions"><button type="button" class="tp-btn ghost" data-act="cancel">Cancel</button><button class="tp-btn primary">Save</button></div>
    </form>`;
}

function render() {
    const active = V.lines.filter(l => !l.deleted);
    const total = active.reduce((s, l) => s + (l.amount || 0), 0);
    const open = ['draft', 'returned'].includes(V.status);
    const can = V.canEdit && open;
    const status = { draft: 'Not signed yet', returned: 'Needs a correction', submitted: 'Signed & submitted', approved: 'Approved' }[V.status] || V.status;

    let notice = '';
    if (V.status === 'returned' && V.returnNote) notice = `<div class="tp-note warn"><b>Please correct:</b><br>${esc(V.returnNote).replace(/\n/g, '<br>')}</div>`;
    else if (open && !V.canEdit) notice = `<div class="tp-note warn">The deadline has passed, so this timesheet is locked. Please contact the music director.</div>`;
    else if (open) notice = `<div class="tp-note">Please check that every service you played or sang is listed with the right times. Add anything that is missing, then sign at the bottom.${V.due ? ` Due <b>${esc(V.due)}</b>.` : ''}</div>`;
    else notice = `<div class="tp-note ok">Thank you! Your timesheet was signed${V.submittedAt ? ' on ' + esc(day(V.submittedAt.slice(0, 10))) : ''}. The music director will review it.</div>`;

    const rows = V.lines.map(l => {
        if (editing === l.id) return `<li class="tp-line editing">${lineForm(l)}</li>`;
        return `<li class="tp-line${l.deleted ? ' deleted' : ''}">
            <div class="tp-line-main">
                <div class="tp-line-date">${esc(day(l.date))}</div>
                <div class="tp-line-event">${esc(l.event)}${l.sick ? ' <span class="tp-sick">Sick</span>' : ''}</div>
                <div class="tp-line-meta">${esc(l.codeLabel)}${l.start ? ' · ' + esc(clock(l.start)) + (l.end ? '–' + esc(clock(l.end)) : '') : ' · <span class="miss">times missing</span>'}${l.note ? ' · ' + esc(l.note) : ''}</div>
            </div>
            <div class="tp-line-side">
                <div class="tp-amount">${l.deleted ? 'removed' : esc(money(l.amount))}</div>
                ${can ? (l.deleted ? `<button class="tp-link" data-act="restore" data-id="${l.id}">Restore</button>`
                                   : `<button class="tp-link" data-act="edit" data-id="${l.id}">Edit</button><button class="tp-link" data-act="delete" data-id="${l.id}">Remove</button>`) : ''}
            </div>
        </li>`;
    }).join('');

    const sign = can ? `<section class="tp-card">
        <h2>Sign &amp; submit</h2>
        <p class="tp-sub">By signing you confirm that this timesheet is correct.</p>
        ${V.hasSavedSignature ? `<label class="tp-check"><input type="checkbox" id="useSaved" checked> Use my saved signature</label>` : ''}
        <div id="drawBox" ${V.hasSavedSignature ? 'hidden' : ''}>
            <div class="tp-pad"><canvas id="pad"></canvas><span class="tp-pad-hint">Sign here with your finger or mouse</span></div>
            <div class="tp-pad-row"><button type="button" class="tp-link" data-act="clear">Clear</button>
                <label class="tp-check"><input type="checkbox" id="remember" checked> Save my signature for next time</label></div>
        </div>
        <button class="tp-btn primary big" data-act="submit" ${active.length ? '' : 'disabled'}>Sign &amp; submit</button>
    </section>` : (V.signature ? `<section class="tp-card"><h2>Your signature</h2><img class="tp-sig" src="${esc(V.signature)}" alt="Signature"></section>` : '');

    app.innerHTML = `
        <section class="tp-card">
            <div class="tp-kicker">${esc(BOOT.abbr)} Timesheet</div>
            <h1>${esc(V.name)}</h1>
            <div class="tp-period">Pay period ${esc(V.period)} · <span class="tp-status s-${esc(V.status)}">${esc(status)}</span></div>
            ${notice}
        </section>
        <section class="tp-card">
            <h2>Entries</h2>
            <ul class="tp-lines">${rows || '<li class="tp-empty">No entries yet.</li>'}</ul>
            ${can ? (editing === 'new' ? lineForm(null) : '<button class="tp-btn" data-act="add">+ Add entry</button>') : ''}
            <div class="tp-total"><span>Total</span><b>${esc(money(total))}</b></div>
        </section>
        ${sign}
        <p class="tp-foot">This page is personal — please do not forward the link.${open ? ` It is valid until ${esc(V.validUntil)}.` : ''}</p>`;

    if (can) {
        const canvas = document.getElementById('pad');
        pad?.destroy?.();
        pad = canvas ? new SignaturePad(canvas, { onChange: (empty) => canvas.parentElement.classList.toggle('signed', !empty) }) : null;
        const useSaved = document.getElementById('useSaved');
        useSaved?.addEventListener('change', () => {
            document.getElementById('drawBox').hidden = useSaved.checked;
            if (!useSaved.checked) setTimeout(() => window.dispatchEvent(new Event('resize')), 0);
        });
    }
}

app.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-act]');
    if (!b) return;
    const act = b.dataset.act, id = Number(b.dataset.id || 0);
    if (act === 'add') { editing = 'new'; render(); app.querySelector('.tp-form input')?.focus(); }
    if (act === 'edit') { editing = id; render(); }
    if (act === 'cancel') { e.preventDefault(); editing = null; render(); }
    if (act === 'delete') { if (window.confirm('Remove this entry from your timesheet?')) await call('line_delete', { lineId: id }); }
    if (act === 'restore') await call('line_restore', { lineId: id });
    if (act === 'clear') pad?.clear();
    if (act === 'submit') {
        const saved = document.getElementById('useSaved')?.checked;
        let signature;
        if (saved) signature = { mode: 'stored' };
        else {
            if (!pad || pad.isEmpty()) { toast('Please sign in the box first.', true); return; }
            signature = { mode: 'drawn', image: pad.toDataURL(), remember: !!document.getElementById('remember')?.checked };
        }
        b.disabled = true;
        if (await call('submit', { signature })) { toast('Thank you — your timesheet was submitted.'); window.scrollTo({ top: 0, behavior: 'smooth' }); }
        else b.disabled = false;
    }
});

app.addEventListener('submit', async (e) => {
    const f = e.target.closest('.tp-form');
    if (!f) return;
    e.preventDefault();
    const fields = Object.fromEntries(new FormData(f).entries());
    const lineId = f.dataset.line === 'new' ? 0 : Number(f.dataset.line);
    if (await call('line_save', { lineId, fields })) toast('Saved.');
});

render();
</script>
</body>
</html>
