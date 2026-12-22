<?php
/**
 * api/email-signature-lib.php — Persönliche E-Mail-Signatur serverseitig (UserPrefs 'email.signature').
 * Für Mails, deren Text als Klartext geschrieben wird (Auditions, Mail an Payroll): die Signatur wird beim
 * Senden angehängt. Erlaubt sind nur einfache Formatierung, Links und Bilder (https / signature-image.php).
 */
require_once __DIR__ . '/db.php';

/** Nur harmlose Style-Angaben (wie cleanStyle in src/core/email-signature.js). */
function esCleanStyle(string $style): string {
    $ok = ['color', 'font-family', 'font-size', 'font-weight', 'font-style', 'text-decoration', 'line-height', 'text-align', 'vertical-align',
           'padding', 'padding-left', 'padding-right', 'padding-top', 'padding-bottom', 'margin', 'margin-top', 'margin-bottom', 'width', 'height',
           'border-left', 'border-right', 'border-top', 'border-bottom'];
    $out = [];
    foreach (explode(';', $style) as $decl) {
        $i = strpos($decl, ':');
        if ($i === false || $i < 1) continue;
        $k = strtolower(trim(substr($decl, 0, $i)));
        $v = trim(substr($decl, $i + 1));
        if (!in_array($k, $ok, true) || preg_match('/url\s*\(|expression|javascript:|[<>]/i', $v) || strlen($v) > 120) continue;
        $out[] = "$k:$v";
    }
    return implode(';', $out);
}

function esSanitize(string $html): string {
    if (trim($html) === '') return '';
    if (strpos($html, '<') === false) $html = nl2br(htmlspecialchars($html, ENT_QUOTES, 'UTF-8'));   // alte Klartext-Signatur
    $doc = new DOMDocument();
    libxml_use_internal_errors(true);
    $doc->loadHTML('<?xml encoding="UTF-8"><div id="sigroot">' . $html . '</div>', LIBXML_HTML_NOIMPLIED | LIBXML_HTML_NODEFDTD);
    libxml_clear_errors();
    $allowed = ['div', 'p', 'br', 'span', 'b', 'strong', 'i', 'em', 'u', 'a', 'img', 'table', 'tbody', 'tr', 'td', 'hr'];   // Outlook-Signaturen: Tabellen
    $walk = function (DOMNode $n) use (&$walk, $allowed) {
        foreach (iterator_to_array($n->childNodes) as $c) {
            if ($c instanceof DOMElement) {
                $tag = strtolower($c->tagName);
                if (in_array($tag, ['script', 'style', 'iframe', 'object', 'embed', 'form', 'svg', 'math'], true)) { $n->removeChild($c); continue; }
                if (!in_array($tag, $allowed, true)) {
                    $walk($c);
                    while ($c->firstChild) $n->insertBefore($c->firstChild, $c);
                    $n->removeChild($c);
                    continue;
                }
                $keep = [];
                if (($st = esCleanStyle($c->getAttribute('style'))) !== '') $keep['style'] = $st;
                if ($tag === 'a' && preg_match('#^(https?:|mailto:|tel:)#i', $c->getAttribute('href'))) $keep['href'] = $c->getAttribute('href');
                if ($tag === 'img') {
                    $src = $c->getAttribute('src');
                    if (!preg_match('#^https://#i', $src)) { $n->removeChild($c); continue; }
                    $keep['src'] = $src;
                    foreach (['width', 'height'] as $d) { $v = preg_replace('/px$/', '', $c->getAttribute($d)); if (ctype_digit($v) && (int)$v <= 1200) $keep[$d] = $v; }
                    $keep['alt'] = mb_substr($c->getAttribute('alt'), 0, 100);
                }
                foreach (iterator_to_array($c->attributes) as $a) $c->removeAttribute($a->name);
                foreach ($keep as $k => $v) $c->setAttribute($k, $v);
                $walk($c);
            }
        }
    };
    $root = $doc->getElementById('sigroot');
    $walk($root);
    $out = '';
    foreach ($root->childNodes as $c) $out .= $doc->saveHTML($c);
    return trim($out);
}

/** Signatur eines Benutzers: ['html' => …, 'text' => …] oder null. */
function esForUser(PDO $pdo, int $uid): ?array {
    $st = $pdo->prepare("SELECT Prefs FROM UserPrefs WHERE BenutzerID = ?");
    $st->execute([$uid]);
    $p = json_decode((string)$st->fetchColumn(), true);
    $html = esSanitize((string)($p['email.signature'] ?? ''));
    if ($html === '') return null;
    $text = trim(html_entity_decode(strip_tags(preg_replace('#<br\s*/?>|</(p|div)>#i', "\n", $html)), ENT_QUOTES, 'UTF-8'));
    return ['html' => '<div style="margin-top:14px">' . $html . '</div>', 'text' => preg_replace("/\n{3,}/", "\n\n", $text)];
}
