<?php
/**
 * /modules/Todo/Todo.php
 * To-Do (neu 29.09.2026): Meeting-Agenden (links) und Aufgaben-Bereiche (rechts) als Karten,
 * nach Vorbild des „Music Office To-Do"-Entwurfs. Logik: Todo.js · Daten: ToDo + TodoLists (db-proxy).
 */
require_once __DIR__ . '/../../api/app-session.php';
appSessionStart();
if (!isset($_SESSION['user'])) {
    http_response_code(401);
    die('Not authenticated');
}
?>
<div id="todo-module" class="module-container">
    <div class="toolbar-card">
        <div class="toolbar-row">
            <div class="toolbar-group td-progress">
                <span class="td-progress-label" id="tdProgressLabel">Loading…</span>
            </div>
            <div class="toolbar-group">
                <button type="button" class="btn btn-secondary" id="tdSticky" aria-pressed="false">Sticky view</button>
                <button type="button" class="btn btn-secondary" id="tdPrintJob">🖨 Print job</button>
                <button type="button" class="btn btn-secondary" id="tdPdfAll">PDF · full list</button>
                <button type="button" class="btn btn-secondary" id="tdAddList">+ List</button>
                <button type="button" class="btn btn-primary" id="tdAddMeeting">+ Meeting agenda</button>
            </div>
        </div>
    </div>

    <div class="td-grid" id="tdGrid">
        <div class="td-col" id="tdColMeetings"></div>
        <div class="td-col" id="tdColAreas"></div>
    </div>
    <div class="td-foot">Click an item to edit it · ✎ for note, due date and list · changes save automatically.</div>
</div>
