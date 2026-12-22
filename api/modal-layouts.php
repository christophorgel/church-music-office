<?php
/**
 * /api/modal-layouts.php
 * CRUD API for Modal Layout JSON files
 *
 * GET  ?name=wedding       → Load specific layout
 * GET  ?list=true           → List all available layouts
 * POST                      → Save layout { name, layout }
 * DELETE ?name=wedding      → Delete layout
 */
require_once __DIR__ . '/app-session.php';
require_once __DIR__ . '/env-loader.php';
appSessionStart();

// Auth check
if (!isset($_SESSION['user'])) {
    http_response_code(401);
    echo json_encode(['error' => 'Not authenticated']);
    exit;
}

header('Content-Type: application/json');

// Schreibende Requests: CSRF-Token Pflicht (der fetch-interceptor hängt ihn automatisch an)
if (in_array($_SERVER['REQUEST_METHOD'], ['POST', 'DELETE'], true)) {
    require_once __DIR__ . '/csrf-helper.php';
    CsrfHelper::validateRequest(true);
}

function isAdmin() {
    $user = $_SESSION['user'] ?? [];
    $perms = $user['permissions'] ?? [];
    return !empty($perms['Admin']) || !empty($user['Admin']) || !empty($user['admin']);
}

$layoutsDir = __DIR__ . '/../layouts';
if (!is_dir($layoutsDir)) {
    mkdir($layoutsDir, 0755, true);
}

$method = $_SERVER['REQUEST_METHOD'];

// Custom fields sub-resource
$isCustomFields = isset($_GET['custom_fields']);

if ($isCustomFields) {
    switch ($method) {
        case 'GET':
            handleGetCustomFields($layoutsDir);
            break;
        case 'POST':
            handlePostCustomFields($layoutsDir);
            break;
        default:
            http_response_code(405);
            echo json_encode(['error' => 'Method not allowed']);
    }
    exit;
}

switch ($method) {
    case 'GET':
        handleGet($layoutsDir);
        break;
    case 'POST':
        handlePost($layoutsDir);
        break;
    case 'DELETE':
        handleDelete($layoutsDir);
        break;
    default:
        http_response_code(405);
        echo json_encode(['error' => 'Method not allowed']);
}

function handleGet($dir) {
    // List all layouts
    if (isset($_GET['list']) && $_GET['list'] === 'true') {
        $layouts = [];
        $files = glob($dir . '/*.json');
        foreach ($files as $file) {
            $basename = basename($file, '.json');
            // Skip internal files (prefixed with _)
            if (strpos($basename, '_') === 0) continue;

            $content = json_decode(file_get_contents($file), true);
            $layouts[] = [
                'name' => $basename,
                'modalTitle' => $content['modalTitle'] ?? $basename,
                'prefix' => $content['prefix'] ?? $basename,
                'mode' => $content['mode'] ?? null,
                'serviceTypeCode' => $content['serviceTypeCode'] ?? null,
                'categoryId' => $content['categoryId'] ?? null,
                'fieldCount' => countFields($content),
                'behaviors' => $content['behaviors'] ?? [],
                'version' => $content['version'] ?? 1,
                'modified' => church_utc_stamp(church_parse_instant(filemtime($file)))   // UTC, shown in the parish time zone
            ];
        }
        echo json_encode($layouts);
        return;
    }

    // Load specific layout
    $name = $_GET['name'] ?? '';
    if (!$name) {
        http_response_code(400);
        echo json_encode(['error' => 'Missing name parameter']);
        return;
    }

    $name = sanitizeName($name);
    $file = $dir . '/' . $name . '.json';

    if (!file_exists($file)) {
        http_response_code(404);
        echo json_encode(['error' => 'Layout not found']);
        return;
    }

    $content = file_get_contents($file);
    echo $content;
}

function handlePost($dir) {
    $input = json_decode(file_get_contents('php://input'), true);

    if (!$input || !isset($input['name']) || !isset($input['layout'])) {
        http_response_code(400);
        echo json_encode(['error' => 'Missing name or layout']);
        return;
    }

    // Admin check for write operations
    if (!isAdmin()) {
        http_response_code(403);
        echo json_encode(['error' => 'Admin access required']);
        return;
    }

    $name = sanitizeName($input['name']);
    $layout = $input['layout'];

    // Validate layout structure
    if (!isset($layout['sections']) || !is_array($layout['sections'])) {
        http_response_code(400);
        echo json_encode(['error' => 'Invalid layout: missing sections array']);
        return;
    }

    $file = $dir . '/' . $name . '.json';

    // Neues Layout darf ein bestehendes nie still überschreiben (Name wird aus dem Titel abgeleitet)
    if (!empty($input['create']) && file_exists($file)) {
        http_response_code(409);
        echo json_encode(['error' => "A layout named \"$name\" already exists", 'code' => 'LAYOUT_EXISTS']);
        return;
    }

    // Vorige Version sichern (layouts/_history/<name>.<timestamp>.json, die letzten 20 je Layout)
    if (file_exists($file)) {
        $histDir = $dir . '/_history';
        if (!is_dir($histDir)) @mkdir($histDir, 0755, true);
        @copy($file, $histDir . '/' . $name . '.' . church_file_stamp() . '.json');
        $old = glob($histDir . '/' . $name . '.*.json') ?: [];
        sort($old);
        foreach (array_slice($old, 0, max(0, count($old) - 20)) as $f) @unlink($f);
    }

    $result = file_put_contents($file, json_encode($layout, JSON_PRETTY_PRINT | JSON_UNESCAPED_UNICODE));

    if ($result === false) {
        http_response_code(500);
        echo json_encode(['error' => 'Failed to save layout']);
        return;
    }

    http_response_code(200);
    echo json_encode([
        'success' => true,
        'name' => $name,
        'modified' => church_utc_stamp()
    ]);
}

function handleDelete($dir) {
    // Admin check
    if (!isAdmin()) {
        http_response_code(403);
        echo json_encode(['error' => 'Admin access required']);
        return;
    }

    $name = $_GET['name'] ?? '';
    if (!$name) {
        http_response_code(400);
        echo json_encode(['error' => 'Missing name parameter']);
        return;
    }

    $name = sanitizeName($name);
    $file = $dir . '/' . $name . '.json';

    if (!file_exists($file)) {
        http_response_code(404);
        echo json_encode(['error' => 'Layout not found']);
        return;
    }

    // Vor dem Löschen sichern (layouts/_history) — Löschen ist sonst nicht rückgängig zu machen
    $histDir = $dir . '/_history';
    if (!is_dir($histDir)) @mkdir($histDir, 0755, true);
    @copy($file, $histDir . '/' . $name . '.' . church_file_stamp() . '.deleted.json');

    if (!unlink($file)) {
        http_response_code(500);
        echo json_encode(['error' => 'Failed to delete layout']);
        return;
    }

    echo json_encode(['success' => true, 'name' => $name]);
}

function sanitizeName($name) {
    // Only allow alphanumeric, hyphens, underscores
    return preg_replace('/[^a-zA-Z0-9_\-]/', '_', strtolower(trim($name)));
}

function countFields($layout) {
    $count = 0;
    if (isset($layout['sections']) && is_array($layout['sections'])) {
        foreach ($layout['sections'] as $section) {
            if (isset($section['fields']) && is_array($section['fields'])) {
                foreach ($section['fields'] as $field) {
                    $type = $field['type'] ?? '';
                    if ($type !== 'heading' && $type !== 'divider' && $type !== 'spacer' && $type !== 'archive-divider') {
                        $count++;
                    }
                }
            }
        }
    }
    return $count;
}

// ============================================================
// CUSTOM FIELDS
// ============================================================

function handleGetCustomFields($dir) {
    $file = $dir . '/_custom_fields.json';
    if (!file_exists($file)) {
        echo json_encode([]);
        return;
    }
    echo file_get_contents($file);
}

function handlePostCustomFields($dir) {
    // Admin check
    if (!isAdmin()) {
        http_response_code(403);
        echo json_encode(['error' => 'Admin access required']);
        return;
    }

    $input = json_decode(file_get_contents('php://input'), true);

    // Single field addition
    if (isset($input['field'])) {
        $field = $input['field'];
        if (empty($field['fieldKey']) || empty($field['fieldType']) || empty($field['label'])) {
            http_response_code(400);
            echo json_encode(['error' => 'Missing fieldKey, fieldType, or label']);
            return;
        }

        $file = $dir . '/_custom_fields.json';
        $fields = [];
        if (file_exists($file)) {
            $fields = json_decode(file_get_contents($file), true) ?: [];
        }

        // Generate DB column name with Custom_ prefix
        $dbColumn = 'Custom_' . preg_replace('/[^a-zA-Z0-9_]/', '_', $field['fieldKey']);
        $field['dbColumn'] = $dbColumn;

        // Check for duplicates
        foreach ($fields as $existing) {
            if ($existing['fieldKey'] === $field['fieldKey']) {
                http_response_code(409);
                echo json_encode(['error' => 'Field key already exists']);
                return;
            }
        }

        $fields[] = $field;
        file_put_contents($file, json_encode($fields, JSON_PRETTY_PRINT | JSON_UNESCAPED_UNICODE));

        echo json_encode(['success' => true, 'field' => $field]);
        return;
    }

    // Bulk replacement
    if (isset($input['fields']) && is_array($input['fields'])) {
        $file = $dir . '/_custom_fields.json';
        file_put_contents($file, json_encode($input['fields'], JSON_PRETTY_PRINT | JSON_UNESCAPED_UNICODE));
        echo json_encode(['success' => true, 'count' => count($input['fields'])]);
        return;
    }

    http_response_code(400);
    echo json_encode(['error' => 'Missing field or fields parameter']);
}
