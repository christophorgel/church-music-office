<?php
/**
 * api/employee-database.php — Menü „Employee Database" (seit 25.10.2026, nur oberster Admin):
 * Nachbau der Excel-Vorlage „Music Employee Database" der Verwaltung (Employee Name, Established hourly rate,
 * Admin Rate, Mass Rate …) mit allen Mitarbeitern, frei um Spalten nach rechts erweiterbar, Download als .xlsx.
 * Seit 04.11.2026 die Basis der Payroll: die sechs Raten-Spalten (TS_EDB_RATE_COLUMNS) sind die Sätze der Person
 * (PayRates), „Payment method" ist ihr Zahlungsweg (PayrollProfiles). Speichern schreibt beides durch.
 *
 * GET  ?action=load            → { data{columns, rows}, people[], modifiedAt, modifiedBy }
 * GET  ?action=xlsx            → Datei „Music Employee Database.xlsx"
 * POST {action: save, data} | {action: reset} | {action: person, userId} (Zeile mit Sätzen aus der Payroll)
 */
require_once __DIR__ . '/endpoint-bootstrap.php';

['user' => $user, 'pdo' => $pdo] = apiBootstrap(['topAdmin' => true, 'deny' => 'Only the top administrator can open the employee database', 'closeSession' => true]);
require_once __DIR__ . '/timesheets-lib.php';
$method = $_SERVER['REQUEST_METHOD'];
$login = mb_substr((string)($user['email'] ?? 'admin'), 0, 64);
$pdo->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION);

const EDB_MAX_COLS = 80;
const EDB_MAX_ROWS = 400;

function edbOut($data, int $code = 200): never { http_response_code($code); echo json_encode($data, JSON_UNESCAPED_UNICODE); exit; }
function edbFail(string $msg, int $code = 400): never { edbOut(['error' => $msg], $code); }
function edbNow(): string { return (new DateTimeImmutable('now', new DateTimeZone(church_identity()['tz'])))->format('Y-m-d H:i:s'); }

/** Spalten für „Reset": die sechs Raten (seit 04.11.2026) und der Zahlungsweg. kind: text | money | calc. */
function edbDefaultColumns(): array {
    $c = fn($id, $label, $kind = 'money', $avg = false) => ['id' => $id, 'label' => $label, 'kind' => $kind, 'avg' => $avg];
    return [
        $c('name', 'Employee Name', 'text'),
        $c('admin', 'Admin Rate (hourly paid)'),
        $c('funeral', 'Funeral / Wedding / Quinceañera'),
        $c('sl', 'Section Leader'),
        $c('cantor', 'Musician (Cantor / Accompanist / Conductor)'),
        $c('children', 'Children Choir / Voice Lessons (hourly paid)'),
        $c('cva7y4q', 'Event coordination'),
        $c('method', 'Payment method', 'text'),
    ];
}
/** Zeile einer Person aus der Payroll: ihre Sätze (PayRates) und der Zahlungsweg. */
function edbPersonCells(PDO $pdo, array $p, array $codes, array $rates, array $groupPay = []): array {
    $uid = (int)$p['BenutzerID'];
    $cells = ['name' => trim($p['Vorname'] . ' ' . $p['Nachname']), 'method' => TS_METHODS[$p['PayMethod']]['label'] ?? (string)$p['PayMethod']];
    foreach (TS_EDB_RATE_COLUMNS as $col => $code) if (isset($rates[$uid][$code])) $cells[$col] = (float)$rates[$uid][$code];
    return array_filter($cells, fn($v) => $v !== null && $v !== '');
}
/** Zahlungsweg aus dem Text der Spalte „Payment method" (Anfang zählt, z. B. „Non-exempt at OLQA – $50 per call"). */
function edbMethodKey(string $label): ?string {
    $l = mb_strtolower(trim($label));
    $best = null; $len = 0;
    foreach (TS_METHODS as $k => $m) {
        $ml = mb_strtolower($m['label']);
        if ($l !== '' && str_starts_with($l, $ml) && mb_strlen($ml) > $len) { $best = $k; $len = mb_strlen($ml); }
    }
    return $best;
}
/** Seit 04.11.2026 ist die Tabelle die Payroll: die Raten-Spalten zeigen PayRates, „Payment method" den Zahlungsweg. */
function edbBind(PDO $pdo, array $data): array {
    $rates = tsRatesAll($pdo, true);
    $methods = $pdo->query("SELECT BenutzerID, PayMethod FROM PayrollProfiles")->fetchAll(PDO::FETCH_KEY_PAIR);
    foreach ($data['rows'] as &$r) {
        $uid = (int)($r['userId'] ?? 0);
        if ($uid <= 0) continue;
        foreach (TS_EDB_RATE_COLUMNS as $col => $code) {
            if (isset($rates[$uid][$code])) $r['cells'][$col] = (float)$rates[$uid][$code];
            else unset($r['cells'][$col]);
        }
        $m = (string)($methods[$uid] ?? '');
        // eigener Zusatz im Text bleibt, solange er denselben Zahlungsweg meint
        if (isset(TS_METHODS[$m]) && edbMethodKey((string)($r['cells']['method'] ?? '')) !== $m) $r['cells']['method'] = TS_METHODS[$m]['label'];
    }
    unset($r);
    return $data;
}
/** Gespeicherte Tabelle in die Payroll schreiben (nur Zeilen mit Person, nur vorhandene Spalten). */
function edbWriteThrough(PDO $pdo, array $data, string $login): void {
    $has = array_flip(array_column($data['columns'], 'id'));
    $ins = $pdo->prepare("INSERT INTO PayRates (BenutzerID, Code, Rate, created_at, modified_at, modified_by) VALUES (?, ?, ?, NOW(), NOW(), ?)
                          ON DUPLICATE KEY UPDATE Rate = VALUES(Rate), modified_at = NOW(), modified_by = VALUES(modified_by)");
    $del = $pdo->prepare("DELETE FROM PayRates WHERE BenutzerID = ? AND Code = ?");
    $prof = $pdo->prepare("INSERT INTO PayrollProfiles (BenutzerID, PayMethod, created_at, modified_at, modified_by) VALUES (?, ?, NOW(), NOW(), ?)
                           ON DUPLICATE KEY UPDATE PayMethod = VALUES(PayMethod), modified_at = NOW(), modified_by = VALUES(modified_by)");
    foreach ($data['rows'] as $r) {
        $uid = (int)($r['userId'] ?? 0);
        if ($uid <= 0) continue;
        foreach (TS_EDB_RATE_COLUMNS as $col => $code) {
            if (!isset($has[$col])) continue;   // Spalte gelöscht → Sätze bleiben
            $v = edbNum($r['cells'][$col] ?? null);
            if ($v !== null && $v > 0) $ins->execute([$uid, $code, $v, $login]);
            else $del->execute([$uid, $code]);
        }
        if (isset($has['method']) && ($k = edbMethodKey((string)($r['cells']['method'] ?? '')))) $prof->execute([$uid, $k, $login]);
    }
}
/** Alle Personen mit Zahlungsweg (für Erstbefüllung und „Add person"). */
function edbPeople(PDO $pdo): array {
    $rows = $pdo->query("SELECT pp.BenutzerID, pp.PayMethod, pp.RoleCodes, b.Vorname, b.Nachname, b.Kantor, b.Organist, b.`Section Leader` AS SL
                         FROM PayrollProfiles pp JOIN Benutzer b ON b.id = pp.BenutzerID
                         WHERE COALESCE(pp.PayMethod, '') <> '' AND b.Aktiv = 1 ORDER BY b.Nachname, b.Vorname")->fetchAll(PDO::FETCH_ASSOC);
    $used = [];
    foreach ($pdo->query("SELECT DISTINCT t.BenutzerID, l.Code FROM TimesheetLines l JOIN Timesheets t ON t.id = l.TimesheetID WHERE l.Deleted = 0")->fetchAll(PDO::FETCH_ASSOC) as $r)
        $used[(int)$r['BenutzerID']][(string)$r['Code']] = true;
    foreach ($rows as &$r) $r['used'] = $used[(int)$r['BenutzerID']] ?? [];
    unset($r);
    return $rows;
}

function edbGroupPay(PDO $pdo): array {
    $out = [];
    foreach ($pdo->query("SELECT m.BenutzerID, m.PayRole, c.PayRate FROM ChoirMembers m JOIN Choirs c ON c.id = m.ChoirID
                          WHERE COALESCE(m.Active, 1) = 1 AND COALESCE(m.PayRole, '') <> ''")->fetchAll(PDO::FETCH_ASSOC) as $r)
        $out[(int)$r['BenutzerID']][] = $r;
    return $out;
}

/** Erstbefüllung: alle Angestellten (Zahlungsweg Timesheet = exempt/non-exempt), keine AP-Honorarkräfte. */
function edbInitial(PDO $pdo): array {
    $codes = tsCodes($pdo); $rates = tsRatesAll($pdo); $gp = edbGroupPay($pdo);
    $rows = [];
    foreach (edbPeople($pdo) as $p) {
        if ((TS_METHODS[$p['PayMethod']]['kind'] ?? '') !== 'timesheet') continue;
        $rows[] = ['id' => 'r' . $p['BenutzerID'], 'userId' => (int)$p['BenutzerID'], 'cells' => edbPersonCells($pdo, $p, $codes, $rates, $gp)];
    }
    return ['columns' => edbDefaultColumns(), 'rows' => $rows];
}

function edbLoad(PDO $pdo): ?array {
    $r = $pdo->query("SELECT Data, modified_at, modified_by, created_at, created_by FROM EmployeeDatabase WHERE Name = 'main'")->fetch(PDO::FETCH_ASSOC);
    return $r ?: null;
}

function edbStore(PDO $pdo, array $data, string $login): void {
    $json = json_encode($data, JSON_UNESCAPED_UNICODE);
    $now = edbNow();
    $pdo->prepare("INSERT INTO EmployeeDatabase (Name, Data, created_at, created_by, modified_at, modified_by) VALUES ('main', ?, ?, ?, ?, ?)
                   ON DUPLICATE KEY UPDATE Data = VALUES(Data), modified_at = VALUES(modified_at), modified_by = VALUES(modified_by)")
        ->execute([$json, $now, $login, $now, $login]);
}

/** Eingehende Tabelle prüfen und säubern. */
function edbClean(array $in): array {
    $cols = []; $ids = [];
    foreach (array_slice((array)($in['columns'] ?? []), 0, EDB_MAX_COLS) as $c) {
        if (!is_array($c)) continue;
        $id = preg_replace('/[^a-z0-9_]/i', '', (string)($c['id'] ?? ''));
        if ($id === '' || isset($ids[$id])) continue;
        $ids[$id] = true;
        $kind = in_array($c['kind'] ?? '', ['text', 'money', 'number', 'calc'], true) ? $c['kind'] : 'text';
        if ($id === 'name') $kind = 'text';
        if ($id === 'est') $kind = 'calc';
        $cols[] = ['id' => $id, 'label' => mb_substr(trim((string)($c['label'] ?? '')), 0, 80), 'kind' => $kind, 'avg' => $kind === 'money' && !empty($c['avg'])];
    }
    if (!isset($ids['name'])) array_unshift($cols, ['id' => 'name', 'label' => 'Employee Name', 'kind' => 'text', 'avg' => false]);
    $rows = [];
    foreach (array_slice((array)($in['rows'] ?? []), 0, EDB_MAX_ROWS) as $r) {
        if (!is_array($r)) continue;
        $cells = [];
        foreach ((array)($r['cells'] ?? []) as $k => $v) {
            if (!isset($ids[$k]) || $k === 'est' || $v === null || $v === '') continue;
            $cells[$k] = is_int($v) || is_float($v) ? $v : mb_substr(trim((string)$v), 0, 500);
        }
        $rows[] = ['id' => mb_substr(preg_replace('/[^a-z0-9_]/i', '', (string)($r['id'] ?? '')), 0, 40) ?: 'r' . bin2hex(random_bytes(4)),
                   'userId' => isset($r['userId']) && (int)$r['userId'] > 0 ? (int)$r['userId'] : null, 'cells' => $cells] + (!empty($r['done']) ? ['done' => true] : []);
    }
    return ['columns' => $cols, 'rows' => $rows, 'hideDone' => !empty($in['hideDone']), 'rev' => (int)($in['rev'] ?? 0)];
}

// ---------------------------------------------------------------- Excel (.xlsx, Office Open XML, ohne Bibliothek)
function edbColName(int $i): string { $s = ''; for ($i++; $i > 0; $i = intdiv($i - 1, 26)) $s = chr(65 + ($i - 1) % 26) . $s; return $s; }
function edbX(string $s): string { return htmlspecialchars($s, ENT_QUOTES | ENT_XML1, 'UTF-8'); }
function edbNum($v): ?float {
    if (is_int($v) || is_float($v)) return (float)$v;
    $s = str_replace([',', '$', ' '], '', (string)$v);
    return $s !== '' && is_numeric($s) ? (float)$s : null;
}

function edbXlsx(array $data): string {
    $cols = $data['columns']; $rows = $data['rows'];
    $avgIdx = [];
    foreach ($cols as $i => $c) if ($c['kind'] === 'money' && !empty($c['avg'])) $avgIdx[] = $i;
    // Styles: 0 normal, 1 Kopf links (fett), 2 Kopf zentriert umbrochen (fett), 3 Währung, 4 Text, 5 Zahl (4 Stellen, berechnet)
    $styles = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        . '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
        . '<numFmts count="2"><numFmt numFmtId="164" formatCode="&quot;$&quot;#,##0.00"/><numFmt numFmtId="165" formatCode="&quot;$&quot;#,##0.00##"/></numFmts>'
        . '<fonts count="2"><font><sz val="11"/><name val="Aptos Narrow"/><family val="2"/></font><font><b/><sz val="11"/><name val="Aptos Narrow"/><family val="2"/></font></fonts>'
        . '<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFD9E1F2"/><bgColor indexed="64"/></patternFill></fill></fills>'
        . '<borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border><border><left style="thin"><color auto="1"/></left><right style="thin"><color auto="1"/></right><top style="thin"><color auto="1"/></top><bottom style="thin"><color auto="1"/></bottom><diagonal/></border></borders>'
        . '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>'
        . '<cellXfs count="6"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>'
        . '<xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf>'
        . '<xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf>'
        . '<xf numFmtId="164" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1"/>'
        . '<xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1"/>'
        . '<xf numFmtId="165" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1"/></cellXfs>'
        . '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>';

    $is = fn(string $ref, string $s, int $st) => '<c r="' . $ref . '" s="' . $st . '" t="inlineStr"><is><t xml:space="preserve">' . edbX($s) . '</t></is></c>';
    $xml = '<row r="1" ht="34.5" customHeight="1">';
    foreach ($cols as $i => $c) $xml .= $is(edbColName($i) . '1', $c['label'], $i === 0 ? 1 : 2);
    $xml .= '</row>';
    foreach ($rows as $n => $r) {
        $rn = $n + 2;
        $xml .= '<row r="' . $rn . '">';
        foreach ($cols as $i => $c) {
            $ref = edbColName($i) . $rn;
            $v = $r['cells'][$c['id']] ?? null;
            if ($c['kind'] === 'calc') {
                // wie die Vorlage: Durchschnitt der Event-Sätze > 0, geteilt durch 1,5
                $vals = array_values(array_filter(array_map(fn($j) => edbNum($r['cells'][$cols[$j]['id']] ?? null), $avgIdx), fn($x) => $x !== null && $x > 0));
                $cache = $vals ? round(array_sum($vals) / count($vals) / 1.5, 4) : null;
                if ($avgIdx) {
                    $refs = array_map(fn($j) => edbColName($j) . $rn, $avgIdx);
                    $f = 'IFERROR(ROUND((' . implode('+', array_map(fn($x) => "N($x)", $refs)) . ')/(' . implode('+', array_map(fn($x) => "COUNTIF($x,\"&gt;0\")", $refs)) . ')/1.5,4),"")';
                    $xml .= '<c r="' . $ref . '" s="5"' . ($cache === null ? ' t="str"' : '') . '><f>' . str_replace('"&gt;0"', '&quot;&gt;0&quot;', $f) . '</f>' . ($cache === null ? '<v></v>' : '<v>' . $cache . '</v>') . '</c>';
                } else {
                    $xml .= '<c r="' . $ref . '" s="4"/>';
                }
                continue;
            }
            if ($v === null || $v === '') { $xml .= '<c r="' . $ref . '" s="' . ($c['kind'] === 'money' ? 3 : 4) . '"/>'; continue; }
            $num = in_array($c['kind'], ['money', 'number'], true) ? edbNum($v) : null;
            if ($num !== null) $xml .= '<c r="' . $ref . '" s="' . ($c['kind'] === 'money' ? 3 : 4) . '"><v>' . $num . '</v></c>';
            else $xml .= $is($ref, (string)$v, 4);
        }
        $xml .= '</row>';
    }
    $widths = '';
    foreach ($cols as $i => $c) {
        $w = $i === 0 ? 26 : max(11, min(24, (int)ceil(mb_strlen($c['label']) * 0.75) + 2));
        if ($c['kind'] === 'text' && $i > 0) $w = 22;
        $widths .= '<col min="' . ($i + 1) . '" max="' . ($i + 1) . '" width="' . $w . '" customWidth="1"/>';
    }
    $last = edbColName(max(0, count($cols) - 1)) . (count($rows) + 1);
    $sheet = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        . '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
        . '<dimension ref="A1:' . $last . '"/>'
        . '<sheetViews><sheetView tabSelected="1" workbookViewId="0"><pane xSplit="1" ySplit="1" topLeftCell="B2" activePane="bottomRight" state="frozen"/></sheetView></sheetViews>'
        . '<sheetFormatPr defaultRowHeight="15"/><cols>' . $widths . '</cols><sheetData>' . $xml . '</sheetData>'
        . '<pageMargins left="0.7" right="0.7" top="0.75" bottom="0.75" header="0.3" footer="0.3"/></worksheet>';

    $tmp = tempnam(sys_get_temp_dir(), 'edb');
    $z = new ZipArchive();
    $z->open($tmp, ZipArchive::OVERWRITE);
    $z->addFromString('[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/><Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/></Types>');
    $z->addFromString('_rels/.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/><Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/></Relationships>');
    $z->addFromString('docProps/app.xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Application>Microsoft Excel</Application></Properties>');
    $z->addFromString('docProps/core.xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:title>Music Employee Database</dc:title><dcterms:created xsi:type="dcterms:W3CDTF">' . str_replace(' ', 'T', church_utc_stamp()) . 'Z' . '</dcterms:created></cp:coreProperties>');
    $z->addFromString('xl/workbook.xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><bookViews><workbookView/></bookViews><sheets><sheet name="Employee Database" sheetId="1" r:id="rId1"/></sheets><calcPr calcId="191029" fullCalcOnLoad="1"/></workbook>');
    $z->addFromString('xl/_rels/workbook.xml.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>');
    $z->addFromString('xl/styles.xml', $styles);
    $z->addFromString('xl/worksheets/sheet1.xml', $sheet);
    $z->close();
    $bin = file_get_contents($tmp);
    @unlink($tmp);
    return $bin;
}

try {
    if ($method === 'GET') {
        $action = (string)($_GET['action'] ?? 'load');
        $row = edbLoad($pdo);
        $data = edbBind($pdo, edbClean($row ? (json_decode((string)$row['Data'], true) ?: edbInitial($pdo)) : edbInitial($pdo)));
        if ($action === 'xlsx') {
            $bin = edbXlsx($data);
            header_remove('Content-Type');
            header('Content-Type: application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
            header('Content-Disposition: attachment; filename="Music Employee Database ' . church_today() . '.xlsx"');
            header('Content-Length: ' . strlen($bin));
            header('Cache-Control: no-store');
            echo $bin;
            exit;
        }
        if (!$row) edbStore($pdo, $data, $login);   // Erstbefüllung festhalten
        $people = array_map(fn($p) => ['id' => (int)$p['BenutzerID'], 'name' => trim($p['Vorname'] . ' ' . $p['Nachname']), 'method' => TS_METHODS[$p['PayMethod']]['label'] ?? $p['PayMethod']], edbPeople($pdo));
        $row = edbLoad($pdo);
        edbOut(['data' => $data, 'people' => $people, 'modifiedAt' => $row['modified_at'] ?? null, 'modifiedBy' => $row['modified_by'] ?? null]);
    }
    if ($method !== 'POST') edbFail('Method not allowed', 405);
    $in = json_decode(file_get_contents('php://input'), true) ?: [];
    $action = (string)($in['action'] ?? '');
    if ($action === 'save') {
        // Versionsschutz (25.10.2026): ein Fenster mit älterem Stand überschreibt keine neueren Änderungen
        $pdo->beginTransaction();
        $cur = $pdo->query("SELECT Data FROM EmployeeDatabase WHERE Name = 'main' FOR UPDATE")->fetchColumn();
        $curData = $cur ? (json_decode((string)$cur, true) ?: []) : [];
        $curRev = (int)($curData['rev'] ?? 0);
        if ((int)($in['rev'] ?? -1) !== $curRev) {
            $pdo->rollBack();
            edbOut(['error' => 'The table was changed in another window. It has been reloaded.', 'conflict' => true, 'data' => edbClean($curData ?: edbInitial($pdo))], 409);
        }
        $data = edbClean(is_array($in['data'] ?? null) ? $in['data'] : []);
        $data['rev'] = $curRev + 1;
        edbWriteThrough($pdo, $data, $login);   // Sätze und Zahlungsweg gelten sofort für Timesheets und Check Requests
        edbStore($pdo, $data, $login);
        $pdo->commit();
        edbOut(['success' => true, 'rev' => $data['rev'], 'modifiedAt' => edbLoad($pdo)['modified_at'] ?? null]);
    }
    if ($action === 'reset') {
        $data = edbInitial($pdo);
        $old = edbLoad($pdo);
        $data['rev'] = (int)((json_decode((string)($old['Data'] ?? ''), true) ?: [])['rev'] ?? 0) + 1;
        edbStore($pdo, $data, $login);
        edbOut(['success' => true, 'data' => $data]);
    }
    if ($action === 'person') {
        $uid = (int)($in['userId'] ?? 0);
        foreach (edbPeople($pdo) as $p) if ((int)$p['BenutzerID'] === $uid)
            edbOut(['success' => true, 'row' => ['id' => 'r' . $uid, 'userId' => $uid, 'cells' => edbPersonCells($pdo, $p, tsCodes($pdo), tsRatesAll($pdo), edbGroupPay($pdo))]]);
        edbFail('Person not found', 404);
    }
    edbFail('Unknown action');
} catch (Throwable $e) {
    error_log('[employee-database] ' . $e->getMessage());
    edbFail('Server error: ' . $e->getMessage(), 500);
}
