<?php
/**
 * api/app-todos.php — To-Do / Task-Manager der iPad-App
 * (IPAD-APP-PLAN.md §3 / A18). GET/POST/PUT/DELETE, Bearer (jeder angemeldete User).
 *
 * Gescopt: Admin sieht ALLE; sonst eigene (Owner) + 'all'-geteilte + mit einem eigenen
 * Chor geteilte + zugewiesene. Ändern/Löschen: Ersteller + Admin, Zugewiesene nur den Status —
 * dieselben Regeln wie im Web (api/table-acl.php). Logik in app-scores-lib.php (CLI-testbar).
 *
 *   GET                       → { todos:[…], lists:[…], users:[{id,name}], choirs:[{id,name}], isAdmin, userId }
 *   POST {text,status?,dueDate?,sharedWith?,note?,assignedTo?,listId?,section?} → { success, todo }
 *   PUT  ?id=<id> {…dieselben Felder, alle optional}                          → { success, todo }
 *   DELETE ?id=<id>           → { success }
 *
 * Listen (TodoLists, wie das Web-Modul: Meeting-Agenden mit Themenblöcken + Aufgabenbereiche):
 *   POST   ?list {title,kind('meeting'|'area'),hint?,accent?,sections?[]} → { success, list }
 *   PUT    ?list=<id> {title?,hint?,accent?,sections?,held?}             → { success, list }
 *   DELETE ?list=<id>         → { success } (löscht die Aufgaben der Liste mit)
 *
 * Felder: text(What), note(Note), status('open'|'done'|'in progress'), dueDate(YYYY-MM-DD|null),
 * assignedTo(BenutzerID|null), listId(TodoLists.id|null = „General"), section(Themenblock),
 * sharedWith('all' | Komma-Liste 'choir:<id>' | null). Owner = Ersteller (fix).
 */

require_once __DIR__ . '/security-headers.php';
header('Content-Type: application/json; charset=UTF-8');

$method = $_SERVER['REQUEST_METHOD'];
if (!in_array($method, ['GET', 'POST', 'PUT', 'DELETE'], true)) {
    http_response_code(405);
    die(json_encode(['error' => 'Method not allowed']));
}

require_once __DIR__ . '/db.php';
require_once __DIR__ . '/app-auth-helper.php';
require_once __DIR__ . '/app-scores-lib.php';
require_once __DIR__ . '/ws-notify.php';   // Live-Sync: offene Web-Tabs sofort benachrichtigen

try {
    $pdo  = getDB();
    $user = appAuthRequire($pdo);

    if ($method === 'GET') {
        echo json_encode(appTodosList($pdo, $user), JSON_UNESCAPED_UNICODE);
        exit;
    }

    if (isset($_GET['list'])) {
        $in = json_decode(file_get_contents('php://input'), true) ?: [];
        $listId = (int)$_GET['list'];
        if ($method === 'POST') {
            $res = appTodoListCreate($pdo, $user, $in);
        } elseif ($listId <= 0) {
            http_response_code(400);
            die(json_encode(['error' => 'list id required', 'code' => 'BAD_INPUT']));
        } elseif ($method === 'PUT') {
            $res = appTodoListUpdate($pdo, $user, $listId, $in);
        } else {
            $res = appTodoListDelete($pdo, $user, $listId) ? [] : null;
        }
        if ($res === null) {
            http_response_code(404);
            die(json_encode(['error' => 'Not found or not allowed', 'code' => 'NOT_FOUND']));
        }
        if (isset($res['error'])) {
            http_response_code(400);
            die(json_encode($res, JSON_UNESCAPED_UNICODE));
        }
        wsNotify($method === 'POST' ? 'create' : ($method === 'PUT' ? 'update' : 'delete'), 'TodoLists', $res['list']['id'] ?? $listId);
        echo json_encode(['success' => true] + $res, JSON_UNESCAPED_UNICODE);
        exit;
    }

    if ($method === 'POST') {
        $in  = json_decode(file_get_contents('php://input'), true) ?: [];
        $res = appTodoCreate($pdo, $user, $in);
        if (isset($res['error'])) {
            http_response_code(400);
            die(json_encode($res, JSON_UNESCAPED_UNICODE));
        }
        wsNotify('create', 'ToDo', (int)$res['todo']['id']);
        echo json_encode(['success' => true] + $res, JSON_UNESCAPED_UNICODE);
        exit;
    }

    $id = (int)($_GET['id'] ?? 0);
    if ($id <= 0) {
        http_response_code(400);
        die(json_encode(['error' => 'id required', 'code' => 'BAD_INPUT']));
    }

    if ($method === 'PUT') {
        $in  = json_decode(file_get_contents('php://input'), true) ?: [];
        $res = appTodoUpdate($pdo, $user, $id, $in);
        if ($res === null) {
            http_response_code(404);
            die(json_encode(['error' => 'Not found or not allowed', 'code' => 'NOT_FOUND']));
        }
        if (isset($res['error'])) {
            http_response_code(400);
            die(json_encode($res, JSON_UNESCAPED_UNICODE));
        }
        wsNotify('update', 'ToDo', $id);
        echo json_encode(['success' => true] + $res, JSON_UNESCAPED_UNICODE);
        exit;
    }

    // DELETE
    if (!appTodoDelete($pdo, $user, $id)) {
        http_response_code(404);
        die(json_encode(['error' => 'Not found or not allowed', 'code' => 'NOT_FOUND']));
    }
    wsNotify('delete', 'ToDo', $id);
    echo json_encode(['success' => true], JSON_UNESCAPED_UNICODE);
} catch (\Throwable $e) {
    error_log('[app-todos] ' . $e->getMessage());
    http_response_code(500);
    echo json_encode(['error' => 'Server error']);
}
