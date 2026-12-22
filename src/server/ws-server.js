/**
 * ws-server.js — Church WebSocket Real-Time Server
 *
 * Empfängt Notifications von PHP (nach DB-Writes) und broadcastet an alle
 * verbundenen Browser-Clients. Zusätzlich: Erkennt Code-Änderungen und
 * triggert client-seitigen Reload.
 *
 * Ablauf:
 *   Browser A → PUT → PHP (db-proxy.php) → SQL → POST /internal/notify → ws-server.js
 *                                                                               │
 *                                                Browser A ◄── socket.io ────  ─┤
 *                                                Browser B ◄── socket.io ────  ─┘
 */

const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { EditingRegistry } = require('./editing-registry');
const { tokenValidUntil } = require('./ws-token');

// ============================================================
// .ENV LADEN — je Instanz (wie api/env-loader.php)
// Jede Kirche hat ihren EIGENEN Dienst aus ihrem App-Ordner (seit 21.09.2026):
//   st-ignatius.church-management.com (frueher httpdocs) → .secrets/.env, darueber die Zusatzdatei
//     .secrets-st-ignatius.church-management.com/.env (hat Vorrang)
//   jede andere Instanz <ordner>              → NUR .secrets-<ordner>/.env, kein Rueckfall
// Werte aus der Umgebung (systemd Environment=) gehen immer vor.
// ============================================================
const APP_DIR = path.resolve(__dirname, '../..');
const HOME_DIR = path.dirname(APP_DIR);
const APP_DIR_NAME = path.basename(APP_DIR);
const IS_MAIN = ['httpdocs', 'st-ignatius.church-management.com'].includes(APP_DIR_NAME);
const ENV_FILES = process.env.APP_SECRETS_PATH ? [process.env.APP_SECRETS_PATH] : IS_MAIN
  ? [path.join(HOME_DIR, '.secrets-st-ignatius.church-management.com/.env'), path.join(HOME_DIR, '.secrets/.env')]
  : [path.join(HOME_DIR, `.secrets-${APP_DIR_NAME}/.env`)];
let envLoaded = 0;
for (const envPath of ENV_FILES) {
  if (!fs.existsSync(envPath)) continue;
  for (const line of fs.readFileSync(envPath, 'utf8').split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    const val = trimmed.slice(eq + 1).trim();
    if (!process.env[key]) process.env[key] = val;   // erste Datei gewinnt (Zusatzdatei vor .secrets/.env)
  }
  envLoaded++;
  console.log('[CHURCH-WS] .env geladen:', envPath);
}
if (!envLoaded) {
  console.error(`[CHURCH-WS] FATAL: keine .env fuer ${APP_DIR_NAME} (${ENV_FILES.join(', ')})`);
  process.exit(1);
}

// ============================================================
// KONFIGURATION
// ============================================================

const PORT = process.env.CHURCH_WS_PORT || 3010;
// Nur Loopback: nginx proxyt /church-ws/ auf 127.0.0.1:3010, von aussen braucht den Port niemand.
// WS_BIND_HOST=0.0.0.0 nur, wenn der Port ausserhalb des Hosts erreichbar sein muss (Container/Docker).
const HOST = process.env.WS_BIND_HOST || '127.0.0.1';
const WS_SECRET = process.env.CHURCH_WS_SECRET || '';
const CORS_ORIGIN = process.env.CHURCH_CORS_ORIGIN || process.env.APP_URL || 'https://st-ignatius.church-management.com';

if (!WS_SECRET) {
  console.error('[CHURCH-WS] FATAL: CHURCH_WS_SECRET nicht gesetzt!');
  process.exit(1);
}
console.log(`[CHURCH-WS] CORS: ${CORS_ORIGIN} | PORT: ${PORT}`);

// ============================================================
// SERVER SETUP
// ============================================================

const app = express();
app.use(express.json({ limit: '1mb' }));

const server = http.createServer(app);
const io = new Server(server, {
  path: '/church-ws/socket.io',
  cors: {
    origin: CORS_ORIGIN,
    methods: ['GET', 'POST'],
    credentials: true,
  },
  pingInterval: 45000,
  pingTimeout: 30000,
});

// ============================================================
// SOCKET.IO — Client-Verbindungen
// ============================================================

let connectedClients = 0;

/*
 * Who has which record open in a dialog (editing-registry.js).
 *
 * Only for browsers that showed a valid token (api/ws-token.php): it names the user and runs out
 * after an hour, the browser gets a fresh one with every heartbeat and registers again. The
 * user id shown to others is the one from the token, never one sent along with `editing:start`.
 * When the token runs out without a new one, the connection is treated like one that never
 * registered and its entries are removed.
 *
 * Who is on a record is only told to the connections that have announced that same record:
 * each record is a room. Records are limited to the tables every signed-in user can read
 * anyway (EDITING_TABLES), since this server cannot check who may see what.
 */
const EDITING_TABLES = ['Dienste', 'Works'];
const editing = new EditingRegistry({ tables: EDITING_TABLES });
const leaveKeys = new Map();   // key for POST /church-ws/leave → connection id

const room = key => `rec:${key}`;

function announceEditing(key) {
  if (!key) return;
  const at = key.indexOf(':');
  io.to(room(key)).emit('editing:changed', { table: key.slice(0, at), id: Number(key.slice(at + 1)), users: editing.usersOf(key) });
}

/** Removes everything the connection announced and tells the others on those records. */
function dropEditing(socket) {
  for (const key of editing.drop(socket.id)) {
    socket.leave(room(key));
    announceEditing(key);
  }
}

const isMember = socket => socket.authenticated && socket.authUntil > Date.now();

/* Broadcasts go to members only. Socket.IO accepts any connection (CORS binds only browsers), so
   an anonymous client must not learn which user changes which table and row. */
function emitMembers(event, payload) {
  for (const s of io.sockets.sockets.values()) {
    if (isMember(s)) s.emit(event, payload);
  }
}

/* A message from a browser can hold anything. Whatever a handler does with it, an error ends
   there and is logged; it does not reach the process. */
const guarded = (name, handler) => (...args) => {
  try { handler(...args); } catch (e) { console.error(`[CHURCH-WS] ${name}: ${e.message}`); }
};
const isIdLike = v => (typeof v === 'number' && Number.isFinite(v)) || (typeof v === 'string' && v.length > 0 && v.length <= 32);

io.on('connection', (socket) => {
  connectedClients++;
  const t0 = Date.now();
  console.log(`[CHURCH-WS] connected ${socket.id} total=${connectedClients}`);

  socket.on('register', guarded('register', (data) => {
    // A user id is a number or its text, a token is text. Anything else is not a registration.
    if (!data || !isIdLike(data.userId)) return;
    if (data.token !== undefined && typeof data.token !== 'string') return;
    // Every register decides anew: a later one without a valid token is no member anymore
    const until = tokenValidUntil(WS_SECRET, data.userId, data.token);
    /* Someone else on the same connection (a session ended and another person signed in on the
       page): what the connection announced was the first person's. The browser announces its
       open dialogs again after registering. */
    if (socket.userId !== undefined && String(socket.userId) !== String(data.userId)) dropEditing(socket);
    socket.userId = data.userId;
    socket.authenticated = until > 0;
    socket.authUntil = until * 1000;
    clearTimeout(socket.authTimer);
    if (socket.authenticated) {
      // The token runs out and no newer one arrived: no member anymore
      socket.authTimer = setTimeout(() => { socket.authenticated = false; dropEditing(socket); }, socket.authUntil - Date.now());
      if (!socket.leaveKey) {
        socket.leaveKey = crypto.randomBytes(16).toString('hex');
        leaveKeys.set(socket.leaveKey, socket.id);
      }
      socket.emit('editing:ready', { leaveKey: socket.leaveKey });
    } else {
      dropEditing(socket);
    }
    console.log(`[CHURCH-WS] register user=${data.userId} ${data.token ? `auth=${socket.authenticated}` : '(no token)'}`);
  }));

  socket.on('editing:start', guarded('editing:start', (data) => {
    if (!isMember(socket) || !data) return;
    const key = editing.start(socket.id, socket.userId, data.table, data.id);
    if (!key) return;
    socket.join(room(key));
    announceEditing(key);
  }));

  // Members only, like editing:start. Someone who is no member anymore has no entries left to take back.
  socket.on('editing:stop', guarded('editing:stop', (data) => {
    if (!isMember(socket) || !data) return;
    const key = editing.stop(socket.id, data.table, data.id);
    if (!key) return;
    socket.leave(room(key));
    announceEditing(key);
  }));

  socket.on('disconnect', (reason) => {
    clearTimeout(socket.authTimer);
    if (socket.leaveKey) leaveKeys.delete(socket.leaveKey);
    dropEditing(socket);
    connectedClients--;
    const dur = ((Date.now() - t0) / 1000).toFixed(1);
    console.log(`[CHURCH-WS] disconnect ${socket.id} reason="${reason}" after ${dur}s total=${connectedClients}`);
  });
});

// ============================================================
// INTERNAL NOTIFY — von PHP nach DB-Writes
// ============================================================

app.post('/internal/notify', (req, res) => {
  if (req.headers['x-ws-secret'] !== WS_SECRET) {
    return res.status(403).json({ error: 'Forbidden' });
  }
  const { table, action, id, userId, revision } = req.body || {};
  if (!table || !action) {
    return res.status(400).json({ error: 'table and action required' });
  }
  console.log(`[CHURCH-WS] notify ${action} ${table}/${id || '*'} by ${userId || '?'}`);
  // revision: counter of the table after this one write, only sent when it stands for record `id` alone
  emitMembers('data:changed', { table, action, id, userId, revision: revision ?? null, timestamp: Date.now() });
  res.json({ ok: true, clients: connectedClients });
});

/*
 * A tab that is being closed cannot rely on its socket to say goodbye (long-polling: the server
 * would only notice after the ping timeout, more than a minute later). It sends this with
 * navigator.sendBeacon instead, with the key it was given when it registered (`editing:ready`).
 */
app.post('/church-ws/leave', (req, res) => {
  const key = typeof req.query.key === 'string' ? req.query.key : '';
  const socket = io.sockets.sockets.get(leaveKeys.get(key));
  if (socket) dropEditing(socket);
  res.status(204).end();
});

// Health
app.get('/health', (_req, res) => {
  res.json({ status: 'ok', clients: connectedClients, uptime: process.uptime(), version: currentVersion });
});

// ============================================================
// VERSION WATCHER — broadcastet bei Code-Änderung
// ============================================================

const CHURCH_DIR = path.resolve(__dirname, '../..');
const WATCH_DIRS = ['src', 'modules', 'styles', 'modale'];
const WATCH_EXT = /\.(js|css|php)$/;
const VERSION_INTERVAL = 5000;

let currentVersion = null;

function scanDir(dir, cb) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) scanDir(p, cb);
    else if (e.isFile()) cb(p);
  }
}

function computeVersion() {
  let latest = 0;
  for (const d of WATCH_DIRS) {
    scanDir(path.join(CHURCH_DIR, d), (fp) => {
      if (WATCH_EXT.test(fp)) {
        try {
          const m = fs.statSync(fp).mtimeMs;
          if (m > latest) latest = m;
        } catch {}
      }
    });
  }
  try {
    const im = fs.statSync(path.join(CHURCH_DIR, 'index.php')).mtimeMs;
    if (im > latest) latest = im;
  } catch {}
  return crypto.createHash('md5').update(String(Math.floor(latest / 1000))).digest('hex').substring(0, 8);
}

function checkVersion() {
  try {
    const v = computeVersion();
    if (currentVersion && v !== currentVersion) {
      console.log(`[CHURCH-WS] code change ${currentVersion} → ${v}, broadcasting app:updated`);
      emitMembers('app:updated', { version: v, previousVersion: currentVersion, timestamp: Date.now() });
    }
    currentVersion = v;
  } catch (e) {
    console.error('[CHURCH-WS] version-check error:', e.message);
  }
}

// ============================================================
// START
// ============================================================

server.listen(PORT, HOST, () => {
  const { address, port } = server.address();
  console.log(`[CHURCH-WS] listening on ${address.includes(':') ? `[${address}]` : address}:${port}`);
  currentVersion = computeVersion();
  console.log(`[CHURCH-WS] initial version: ${currentVersion}`);
  setInterval(checkVersion, VERSION_INTERVAL);
});
