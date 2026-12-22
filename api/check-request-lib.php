<?php
/**
 * api/check-request-lib.php — Check Requests für alle Benutzer (seit 30.09.2026).
 *
 * Jeder Benutzer legt eigene Entwürfe an (ReimbursementDrafts.OwnerID) mit Positionen
 * (ReimbursementDraftItems) und Belegen (ReimbursementReceipts). Ablauf wie in Timesheets:
 *   draft/returned → submitted (Antragsteller reicht ein)
 *   submitted → approved (Music Director unterschreibt, Unterschrift aus UserSignatures)
 *   submitted → returned (mit Notiz zurück an den Antragsteller) · submitted → draft (zurückziehen)
 *   approved → submitted (Genehmigung zurücknehmen)
 * Der Music Director ist sein eigener Supervisor: eigene Entwürfe genehmigt er direkt.
 * Genehmigen darf: Admin oder der Music Director (AppConfig contact_music_director).
 * Budget (seit 30.09.2026): der Genehmiger wählt je Position die Budget-Unterkategorie (BudgetLineID),
 * genehmigen bucht je Position eine BudgetItems-Zeile, „Undo approval" nimmt sie wieder heraus.
 *
 * Genutzt von api/check-requests.php (Aktionen), api/table-acl.php (db-proxy-Rechte) und
 * api/reimbursement-receipts.php (Belege).
 */

require_once __DIR__ . '/db.php';

const CR_MAX_ITEMS = 8;                       // Zeilen unter „Office use only" (CheckRequest.js → CR_ITEM_ROWS)
const CR_EDITABLE  = ['draft', 'returned'];   // nur hier darf der Antragsteller ändern
// Diese Felder setzt nur der Ablauf (check-requests.php), nie der db-proxy
const CR_WORKFLOW_FIELDS = ['Status', 'OwnerID', 'SubmittedAt', 'ApprovedAt', 'ApprovedBy', 'SupervisorSignature', 'ReturnNote', 'FinalizedAt'];

class CheckRequestError extends RuntimeException {
    public int $http;
    public function __construct(string $msg, int $http = 400) { parent::__construct($msg); $this->http = $http; }
}

/** BenutzerID des Music Directors (Einstellung contact_music_director), 0 = keiner eingetragen. */
function crMusicDirectorId(PDO $pdo): int {
    try {
        $st = $pdo->prepare("SELECT `Value` FROM AppConfig WHERE `Key` = 'contact_music_director' LIMIT 1");
        $st->execute();
        return (int)$st->fetchColumn();
    } catch (Throwable $e) {
        return 0;
    }
}

/** Darf genehmigen (und alle Anträge sehen)? Admin oder Music Director — außer mit der Ausnahme
 *  noApproveCheckRequests (z. B. der Assistent: Admin, stellt aber nur eigene Anträge). */
function crIsApprover(PDO $pdo, ?array $user): bool {
    if (!is_array($user)) return false;
    $uid = (int)($user['id'] ?? 0);
    require_once __DIR__ . '/user-restrictions.php';
    if ($uid > 0 && userRestrictions($uid)['noApproveCheckRequests']) return false;
    if (!empty($user['permissions']['Admin'])) return true;
    return $uid > 0 && $uid === crMusicDirectorId($pdo);
}

/** Genehmiger-IDs (für Benachrichtigungen): Music Director, sonst alle aktiven Admins, die genehmigen dürfen. */
function crApproverIds(PDO $pdo): array {
    $md = crMusicDirectorId($pdo);
    if ($md > 0) return [$md];
    require_once __DIR__ . '/user-restrictions.php';
    $ids = array_map('intval', $pdo->query("SELECT id FROM Benutzer WHERE Admin = 1 AND Aktiv = 1")->fetchAll(PDO::FETCH_COLUMN));
    return array_values(array_filter($ids, fn($id) => !userRestrictions($id)['noApproveCheckRequests']));
}

function crDraft(PDO $pdo, int $id, bool $lock = false): ?array {
    $st = $pdo->prepare("SELECT * FROM ReimbursementDrafts WHERE id = ?" . ($lock ? ' FOR UPDATE' : ''));
    $st->execute([$id]);
    return $st->fetch(PDO::FETCH_ASSOC) ?: null;
}

function crCanView(PDO $pdo, array $draft, ?array $user): bool {
    return crIsApprover($pdo, $user) || ((int)($user['id'] ?? 0) > 0 && (int)$draft['OwnerID'] === (int)$user['id']);
}

/** Inhalt ändern (Titel, Kopf, Positionen, Belege): nur der Besitzer, nur solange offen/zurückgegeben. */
function crCanEdit(array $draft, ?array $user): bool {
    $uid = (int)($user['id'] ?? 0);
    return $uid > 0 && (int)$draft['OwnerID'] === $uid && in_array((string)$draft['Status'], CR_EDITABLE, true);
}

function crDraftIdForItem(PDO $pdo, int $itemId): ?int {
    $st = $pdo->prepare("SELECT DraftID FROM ReimbursementDraftItems WHERE id = ?");
    $st->execute([$itemId]);
    $v = $st->fetchColumn();
    return $v === false ? null : (int)$v;
}

/** IDs der Anträge, die der Benutzer sehen darf (null = alle). */
function crVisibleDraftIds(PDO $pdo, ?array $user): ?array {
    if (crIsApprover($pdo, $user)) return null;
    $st = $pdo->prepare("SELECT id FROM ReimbursementDrafts WHERE OwnerID = ?");
    $st->execute([(int)($user['id'] ?? 0)]);
    return array_map('intval', $st->fetchAll(PDO::FETCH_COLUMN));
}

// ============================================================
// db-proxy-Rechte (table-acl.php)
// ============================================================

/** GET-Listen der drei Tabellen auf sichtbare Anträge einschränken. */
function crFilterRows(string $table, array $rows, ?array $user): array {
    $pdo = getDB();
    $visible = crVisibleDraftIds($pdo, $user);
    if ($visible === null) return $rows;
    $set = array_flip($visible);
    $field = fn($row, $f) => (isset($row['fields']) && is_array($row['fields'])) ? ($row['fields'][$f] ?? null) : ($row[$f] ?? null);
    if ($table === 'ReimbursementDrafts') {
        return array_values(array_filter($rows, fn($r) => isset($set[(int)($field($r, 'id') ?? $r['id'] ?? 0)])));
    }
    if ($table === 'ReimbursementDraftItems') {
        return array_values(array_filter($rows, fn($r) => isset($set[(int)$field($r, 'DraftID')])));
    }
    // ReimbursementReceipts: über die Position
    $items = $pdo->query("SELECT id, DraftID FROM ReimbursementDraftItems")->fetchAll(PDO::FETCH_KEY_PAIR);
    return array_values(array_filter($rows, fn($r) => isset($set[(int)($items[(int)$field($r, 'DraftItemID')] ?? 0)])));
}

/** POST/PUT/DELETE auf ReimbursementDrafts über db-proxy. */
function crAclDraftWrite(string $method, ?array $fields, $id): bool {
    $user = $_SESSION['user'] ?? null;
    $uid = (int)($user['id'] ?? 0);
    if ($uid <= 0) return false;
    $fields = is_array($fields) ? $fields : [];
    if ($method === 'POST') {
        // Neuer Entwurf gehört immer dem, der ihn anlegt, und startet als 'draft'
        if ((int)($fields['OwnerID'] ?? 0) !== $uid) return false;
        if (isset($fields['Status']) && $fields['Status'] !== 'draft') return false;
        foreach (CR_WORKFLOW_FIELDS as $f) if (!in_array($f, ['OwnerID', 'Status'], true) && array_key_exists($f, $fields)) return false;
        return true;
    }
    if ($id === null || $id === '') return false;
    $draft = crDraft(getDB(), (int)$id);
    if (!$draft) return false;
    if ($method === 'DELETE') return crCanEdit($draft, $user) && (string)$draft['Status'] === 'draft';
    // PUT: Inhalt nur Besitzer + offen; Ablauf-Felder nie. „Last downloaded" darf jeder setzen, der sieht.
    if ($fields && !array_diff(array_keys($fields), ['LastDownloadedAt'])) return crCanView(getDB(), $draft, $user);
    if (array_intersect(array_keys($fields), CR_WORKFLOW_FIELDS)) return false;
    return crCanEdit($draft, $user);
}

/** POST/PUT/DELETE auf ReimbursementDraftItems über db-proxy. */
function crAclItemWrite(string $method, ?array $fields, $id): bool {
    $user = $_SESSION['user'] ?? null;
    $pdo = getDB();
    $draftId = $method === 'POST' ? (int)($fields['DraftID'] ?? 0) : (($id === null || $id === '') ? 0 : (int)crDraftIdForItem($pdo, (int)$id));
    // Eine Position darf nicht in einen anderen Antrag umgehängt werden
    if ($method === 'PUT' && is_array($fields) && array_key_exists('DraftID', $fields) && (int)$fields['DraftID'] !== $draftId) return false;
    if ($draftId <= 0) return false;
    $draft = crDraft($pdo, $draftId);
    if ($draft === null) return false;
    if (crCanEdit($draft, $user)) return !is_array($fields) || !array_key_exists('BudgetItemID', $fields);   // Buchung setzt nur der Ablauf
    // Genehmiger: bei eingereichten Anträgen NUR die Budget-Unterkategorie der Position setzen
    return $method === 'PUT' && $draft['Status'] === 'submitted' && crIsApprover($pdo, $user)
        && is_array($fields) && $fields && !array_diff(array_keys($fields), ['BudgetLineID']);
}

// ============================================================
// Prüfung + Ablauf
// ============================================================

/** Vollständig? Wirft CheckRequestError mit der ersten Lücke. */
function crValidate(PDO $pdo, array $draft): void {
    $check = json_decode((string)($draft['CheckData'] ?? ''), true);
    if (!is_array($check) || trim((string)($check['name'] ?? '')) === '') throw new CheckRequestError('Please choose who the check is payable to.');
    // Adresse nur nötig, wenn der Scheck geschickt wird (nicht bei „Pick up at office")
    if (($check['delivery'] ?? 'mail') !== 'pickup' && (trim((string)($check['street'] ?? '')) === '' || trim((string)($check['city'] ?? '')) === '')) {
        throw new CheckRequestError('The payee needs an address (street and city) — or choose “Pick up at office”.');
    }
    if (trim((string)($check['reason'] ?? '')) === '') throw new CheckRequestError('Please enter the reason for payment.');
    $st = $pdo->prepare("SELECT Vendor, Datum, Betrag FROM ReimbursementDraftItems WHERE DraftID = ? ORDER BY id");
    $st->execute([(int)$draft['id']]);
    $items = $st->fetchAll(PDO::FETCH_ASSOC);
    if (!$items) throw new CheckRequestError('Add at least one item.');
    if (count($items) > CR_MAX_ITEMS) throw new CheckRequestError('A check request has room for ' . CR_MAX_ITEMS . ' items. Please move the others to a new draft.');
    foreach ($items as $it) {
        if (trim((string)$it['Vendor']) === '' || !$it['Datum'] || !((float)$it['Betrag'] > 0)) {
            throw new CheckRequestError('Every item needs a date, a vendor/payee and an amount.');
        }
    }
}

function crSetStatus(PDO $pdo, int $id, array $set, string $login): void {
    $cols = [];
    $vals = [];
    foreach ($set as $k => $v) {
        if ($v === 'UTC_TIMESTAMP()') { $cols[] = "`$k` = UTC_TIMESTAMP()"; continue; }
        $cols[] = "`$k` = ?"; $vals[] = $v;
    }
    $cols[] = 'modified_at = UTC_TIMESTAMP()';
    $cols[] = 'modified_by = ?';
    $vals[] = mb_substr($login, 0, 64);
    $vals[] = $id;
    $pdo->prepare('UPDATE ReimbursementDrafts SET ' . implode(', ', $cols) . ' WHERE id = ?')->execute($vals);
}

/** Antragsteller reicht ein. */
function crSubmit(PDO $pdo, int $id, array $user, string $login): array {
    $d = crDraft($pdo, $id) ?? throw new CheckRequestError('Check request not found.', 404);
    if (!crCanEdit($d, $user)) throw new CheckRequestError('Only open drafts of your own can be submitted.', 409);
    // Empfänger = Person aus der Benutzerliste; normale Benutzer nur an sich selbst (Admins an jede Person)
    $check = json_decode((string)($d['CheckData'] ?? ''), true) ?: [];
    if (empty($user['permissions']['Admin']) && ($check['payeeRef'] ?? '') !== 'u:' . (int)$user['id']) {
        throw new CheckRequestError('You can only request checks payable to yourself.');
    }
    // Offizielle Namen (21.10.2026): Rufname im System (z. B. „Chris"), auf dem Formular der Legal Name
    // aus dem Zahlungsprofil — für Empfänger (payeeRef u:ID) und Antragsteller
    $legal = fn(int $uid) => crPersonName($pdo, $uid);
    $fixed = $check;
    if (preg_match('/^u:(\d+)$/', (string)($check['payeeRef'] ?? ''), $m)) $fixed['name'] = $legal((int)$m[1]);
    if (!empty($d['OwnerID']) && ($check['requester'] ?? '') !== '') $fixed['requester'] = $legal((int)$d['OwnerID']);
    if ($fixed !== $check && trim((string)$fixed['name']) !== '' && $fixed['name'] !== 'Someone') {
        $pdo->prepare("UPDATE ReimbursementDrafts SET CheckData = ? WHERE id = ?")
            ->execute([json_encode($fixed, JSON_UNESCAPED_UNICODE), $id]);
        $d = crDraft($pdo, $id);
    }
    crValidate($pdo, $d);
    crSetStatus($pdo, $id, ['Status' => 'submitted', 'SubmittedAt' => 'UTC_TIMESTAMP()', 'ReturnNote' => null], $login);
    crMailSubmitted($pdo, $id);
    return crDraft($pdo, $id);
}

/** Antragsteller zieht zurück (solange noch nicht genehmigt). */
function crWithdraw(PDO $pdo, int $id, array $user, string $login): array {
    $d = crDraft($pdo, $id) ?? throw new CheckRequestError('Check request not found.', 404);
    if ((int)$d['OwnerID'] !== (int)$user['id'] || $d['Status'] !== 'submitted') throw new CheckRequestError('Only your own submitted requests can be withdrawn.', 409);
    crSetStatus($pdo, $id, ['Status' => 'draft', 'SubmittedAt' => null], $login);
    return crDraft($pdo, $id);
}

/**
 * Music Director genehmigt mit Unterschrift ($sig wie in Timesheets: {useStored:true} oder
 * {image:'data:image/png;base64,…', remember:bool}). Eigene offene Entwürfe genehmigt er direkt.
 */
function crApprove(PDO $pdo, int $id, array $user, $sig, string $login): array {
    if (!crIsApprover($pdo, $user)) throw new CheckRequestError('Only the Music Director can approve check requests.', 403);
    $ownTx = !$pdo->inTransaction();
    if ($ownTx) $pdo->beginTransaction();
    try {
        $d = crDraft($pdo, $id, true) ?? throw new CheckRequestError('Check request not found.', 404);
        $own = (int)$d['OwnerID'] === (int)$user['id'] && in_array($d['Status'], CR_EDITABLE, true);
        if ($d['Status'] !== 'submitted' && !$own) throw new CheckRequestError('This check request is not waiting for approval.', 409);
        crValidate($pdo, $d);
        crCheckBudgetLines($pdo, $id);
        require_once __DIR__ . '/timesheets-lib.php';
        $image = tsSignatureForAction($pdo, (int)$user['id'], $sig);   // gespeicherte oder neu gezeichnete Unterschrift
        crBook($pdo, $d, $login);
        crSetStatus($pdo, $id, [
            'Status' => 'approved', 'ApprovedAt' => 'UTC_TIMESTAMP()', 'ApprovedBy' => (int)$user['id'],
            'SupervisorSignature' => $image, 'ReturnNote' => null,
        ], $login);
        if (!$d['SubmittedAt']) crSetStatus($pdo, $id, ['SubmittedAt' => 'UTC_TIMESTAMP()'], $login);
        if ($ownTx) $pdo->commit();
    } catch (Throwable $e) {
        if ($ownTx && $pdo->inTransaction()) $pdo->rollBack();
        throw $e;
    }
    if ((int)$d['OwnerID'] !== (int)$user['id']) crMailApproved($pdo, $id);   // eigener Antrag: keine Mail an sich selbst
    return crDraft($pdo, $id);
}

/** Music Director gibt mit Notiz zurück. */
function crReturn(PDO $pdo, int $id, array $user, string $note, string $login): array {
    if (!crIsApprover($pdo, $user)) throw new CheckRequestError('Only the Music Director can return check requests.', 403);
    $d = crDraft($pdo, $id) ?? throw new CheckRequestError('Check request not found.', 404);
    if ($d['Status'] !== 'submitted') throw new CheckRequestError('Only submitted requests can be returned.', 409);
    $note = trim($note);
    if ($note === '') throw new CheckRequestError('Please tell the requester what to change.');
    crSetStatus($pdo, $id, ['Status' => 'returned', 'ReturnNote' => mb_substr($note, 0, 2000)], $login);
    return crDraft($pdo, $id);
}

/** Genehmigung zurücknehmen (Unterschrift entfernen) → wieder eingereicht. */
function crUnapprove(PDO $pdo, int $id, array $user, string $login): array {
    if (!crIsApprover($pdo, $user)) throw new CheckRequestError('Only the Music Director can undo an approval.', 403);
    $d = crDraft($pdo, $id) ?? throw new CheckRequestError('Check request not found.', 404);
    if ($d['Status'] !== 'approved') throw new CheckRequestError('This check request is not approved.', 409);
    crUnbook($pdo, $id);
    crSetStatus($pdo, $id, ['Status' => 'submitted', 'ApprovedAt' => null, 'ApprovedBy' => null, 'SupervisorSignature' => null], $login);
    return crDraft($pdo, $id);
}

/** Jede Position braucht eine aktive Budget-Unterkategorie, bevor genehmigt wird. */
function crCheckBudgetLines(PDO $pdo, int $id): void {
    $st = $pdo->prepare("SELECT COUNT(*) FROM ReimbursementDraftItems i LEFT JOIN BudgetLines l ON l.id = i.BudgetLineID AND l.Active = 1
                          WHERE i.DraftID = ? AND l.id IS NULL");
    $st->execute([$id]);
    if ((int)$st->fetchColumn() > 0) throw new CheckRequestError('Please choose a budget category for every item before approving.');
}

/** Genehmigt → je Position eine BudgetItems-Zeile (Buchungsdatum-Regel wie früher beim Finalize). */
function crBook(PDO $pdo, array $d, string $login): void {
    require_once __DIR__ . '/reimbursement-finalize-lib.php';   // reimbBookingDate()
    crUnbook($pdo, (int)$d['id']);
    $check = json_decode((string)($d['CheckData'] ?? ''), true) ?: [];
    $payee = trim((string)($check['name'] ?? ''));
    $st = $pdo->prepare("SELECT id, Datum, Vendor, Notiz, Betrag, BudgetLineID FROM ReimbursementDraftItems WHERE DraftID = ? ORDER BY id");
    $st->execute([(int)$d['id']]);
    $ins = $pdo->prepare("INSERT INTO BudgetItems (Beschreibung, Datum, Betrag, BudgetLineID, BenutzerID, Paid, Notiz, created_at, created_by)
                          VALUES (?, ?, ?, ?, ?, 0, ?, UTC_TIMESTAMP(), ?)");
    $upd = $pdo->prepare("UPDATE ReimbursementDraftItems SET BudgetItemID = ? WHERE id = ?");
    foreach ($st->fetchAll(PDO::FETCH_ASSOC) as $it) {
        $booking = reimbBookingDate((string)$it['Datum']);
        $what = trim((string)$it['Vendor']);
        $notiz = 'Check Request #' . (int)$d['id'] . ($booking['note'] !== '' ? ' — ' . $booking['note'] : '');
        $ins->execute([mb_substr(($payee !== '' ? "$payee: " : '') . $what, 0, 255), $booking['date'],
                       number_format(round((float)$it['Betrag'], 2), 2, '.', ''), (int)$it['BudgetLineID'], (int)$d['OwnerID'],
                       mb_substr($notiz, 0, 255), mb_substr($login, 0, 64)]);
        $upd->execute([(int)$pdo->lastInsertId(), (int)$it['id']]);
    }
}

/** Buchungen eines Antrags wieder aus dem Budget nehmen („Undo approval"). */
function crUnbook(PDO $pdo, int $id): void {
    $st = $pdo->prepare("SELECT BudgetItemID FROM ReimbursementDraftItems WHERE DraftID = ? AND BudgetItemID IS NOT NULL");
    $st->execute([$id]);
    $ids = array_map('intval', $st->fetchAll(PDO::FETCH_COLUMN));
    if ($ids) {
        $ph = implode(',', array_fill(0, count($ids), '?'));
        $pdo->prepare("DELETE FROM BudgetItems WHERE id IN ($ph) AND Notiz LIKE 'Check Request #%'")->execute($ids);
        $pdo->prepare("UPDATE ReimbursementDraftItems SET BudgetItemID = NULL WHERE DraftID = ?")->execute([$id]);
    }
}

/** Name auf Formularen/Mails: Legal Name aus dem Zahlungsprofil, sonst Vor- und Nachname (Rufname). */
function crPersonName(PDO $pdo, int $uid): string {
    $st = $pdo->prepare("SELECT COALESCE(NULLIF(TRIM(p.LegalName), ''), TRIM(CONCAT(COALESCE(b.Vorname,''), ' ', COALESCE(b.Nachname,''))))
                           FROM Benutzer b LEFT JOIN PayrollProfiles p ON p.BenutzerID = b.id WHERE b.id = ?");
    $st->execute([$uid]);
    return (string)($st->fetchColumn() ?: 'Someone');
}

function crTitle(PDO $pdo, int $id): string {
    $st = $pdo->prepare("SELECT Title FROM ReimbursementDrafts WHERE id = ?");
    $st->execute([$id]);
    return (string)($st->fetchColumn() ?: 'Check request');
}

// ============================================================
// E-Mails (englisch): Einreichen → Music Director, Genehmigt → Antragsteller
// ============================================================

/** Versand; in Tests (CR_MAIL_CAPTURE) nur mitschreiben, bei CR_NO_NOTIFY gar nicht. */
function crSendMail(array $to, string $subject, string $html): void {
    $to = array_values(array_filter($to));
    if (!$to) return;
    if (defined('CR_MAIL_CAPTURE')) { $GLOBALS['CR_MAILS'][] = ['to' => $to, 'subject' => $subject, 'html' => $html]; return; }
    if (defined('CR_NO_NOTIFY')) return;
    try {
        require_once __DIR__ . '/mail-helper.php';
        $text = trim(html_entity_decode(strip_tags(preg_replace('#<(br|/p|/tr|/li|/h\d)>#i', "\n", $html)), ENT_QUOTES, 'UTF-8'));
        $res = sendChurchMail($to, $subject, $html, $text);
        if (empty($res['ok'])) error_log('[check-requests] mail failed: ' . ($res['error'] ?? '?') . ' — ' . $subject);
    } catch (Throwable $e) {
        error_log('[check-requests] mail: ' . $e->getMessage());
    }
}

function crUserEmail(PDO $pdo, int $uid): string {
    $st = $pdo->prepare("SELECT Email FROM Benutzer WHERE id = ?");
    $st->execute([$uid]);
    return trim((string)$st->fetchColumn());
}

function crAppLink(): string {
    require_once __DIR__ . '/env-loader.php';
    $url = function_exists('church_identity') ? (church_identity()['url'] ?? '') : '';
    return $url ? rtrim($url, '/') . '/?tab=CheckRequests' : '';
}

/** Kopf + Positionen eines Antrags als kleine HTML-Übersicht. */
function crSummaryHtml(PDO $pdo, array $d): array {
    $esc = fn($v) => htmlspecialchars((string)$v, ENT_QUOTES, 'UTF-8');
    $check = json_decode((string)($d['CheckData'] ?? ''), true) ?: [];
    $st = $pdo->prepare("SELECT Datum, Vendor, Notiz, Betrag FROM ReimbursementDraftItems WHERE DraftID = ? ORDER BY id");
    $st->execute([(int)$d['id']]);
    $items = $st->fetchAll(PDO::FETCH_ASSOC);
    $total = array_sum(array_map(fn($i) => (float)$i['Betrag'], $items));
    $money = fn($n) => '$' . number_format((float)$n, 2);
    $date = fn($iso) => $iso ? church_format_day((string)$iso, 'M j, Y') : '';
    $td = 'style="padding:4px 10px 4px 0;vertical-align:top"';
    $rows = '';
    foreach ($items as $it) {
        $rows .= "<tr><td $td>" . $esc($date($it['Datum'])) . "</td><td $td>" . $esc($it['Vendor'])
               . "</td><td $td align=\"right\">" . $esc($money($it['Betrag'])) . '</td></tr>';
    }
    $address = trim(implode(', ', array_filter([$check['street'] ?? '', trim(($check['city'] ?? '') . ', ' . trim(($check['state'] ?? '') . ' ' . ($check['zip'] ?? '')), ', ')])));
    $html = '<table style="border-collapse:collapse;font-size:14px;margin:8px 0 14px">'
          . "<tr><td $td><strong>Request</strong></td><td $td>" . $esc($d['Title']) . '</td></tr>'
          . "<tr><td $td><strong>Person requesting</strong></td><td $td>" . $esc(crPersonName($pdo, (int)$d['OwnerID'])) . '</td></tr>'
          . "<tr><td $td><strong>Payable to</strong></td><td $td>" . $esc($check['name'] ?? '') . ($address ? '<br><span style="color:#666">' . $esc($address) . '</span>' : '') . '</td></tr>'
          . "<tr><td $td><strong>Reason</strong></td><td $td>" . $esc($check['reason'] ?? '') . '</td></tr>'
          . (!empty($check['needed']) ? "<tr><td $td><strong>Date needed</strong></td><td $td>" . $esc($date($check['needed'])) . '</td></tr>' : '')
          . "<tr><td $td><strong>Check delivery</strong></td><td $td>" . (($check['delivery'] ?? 'mail') === 'pickup' ? 'Pick up at the office' : 'Mail to address') . '</td></tr>'
          . "<tr><td $td><strong>Total</strong></td><td $td><strong>" . $esc($money($total)) . '</strong></td></tr>'
          . '</table>'
          . '<table style="border-collapse:collapse;font-size:13px;margin:0 0 14px"><tr style="color:#666">'
          . "<td $td>Date</td><td $td>Vendor / payee</td><td $td align=\"right\">Amount</td></tr>" . $rows . '</table>';
    return ['html' => $html, 'total' => $money($total), 'count' => count($items), 'payee' => (string)($check['name'] ?? '')];
}

/** Eingereicht → E-Mail an den Music Director (ohne eingetragenen MD: an die Admins). */
function crMailSubmitted(PDO $pdo, int $id): void {
    $d = crDraft($pdo, $id);
    if (!$d) return;
    $to = array_map(fn($uid) => crUserEmail($pdo, $uid), crApproverIds($pdo));
    $who = crPersonName($pdo, (int)$d['OwnerID']);
    $sum = crSummaryHtml($pdo, $d);
    $link = crAppLink();
    $esc = fn($v) => htmlspecialchars((string)$v, ENT_QUOTES, 'UTF-8');
    $total = (float)preg_replace('/[^\d.]/', '', $sum['total']);
    $html = '<p><strong>' . $esc($who) . '</strong> submitted a check request for your approval.</p>' . $sum['html']
          . ($total > 2000 ? '<p style="color:#92400e">Above $2,000 — Director of Finance and/or Pastor approval is required as well.</p>' : '')
          . '<p>Please review and sign it in <strong>Check Requests</strong>' . ($link ? ' (<a href="' . $esc($link) . '">open</a>)' : '') . '.</p>';
    crSendMail($to, "Check request to approve: $who — {$sum['total']}", $html);
}

/** Genehmigt → E-Mail an den Antragsteller. */
function crMailApproved(PDO $pdo, int $id): void {
    $d = crDraft($pdo, $id);
    if (!$d) return;
    $email = crUserEmail($pdo, (int)$d['OwnerID']);
    if ($email === '') return;
    $st = $pdo->prepare("SELECT Vorname FROM Benutzer WHERE id = ?");
    $st->execute([(int)$d['OwnerID']]);
    $first = trim((string)$st->fetchColumn());
    $sum = crSummaryHtml($pdo, $d);
    $link = crAppLink();
    $esc = fn($v) => htmlspecialchars((string)$v, ENT_QUOTES, 'UTF-8');
    $by = crPersonName($pdo, (int)$d['ApprovedBy']);
    $html = '<p>Hi ' . $esc($first ?: 'there') . ',</p>'
          . '<p>your check request has been <strong>approved and signed</strong> by ' . $esc($by) . '.</p>' . $sum['html']
          . '<p>You can download the signed form with your receipts in <strong>Check Requests</strong>' . ($link ? ' (<a href="' . $esc($link) . '">open</a>)' : '')
          . ' — please print it and hand it in at the parish office.</p>'
          . '<p>Thank you!</p>';
    crSendMail([$email], "Your check request was approved — {$sum['total']}", $html);
}

