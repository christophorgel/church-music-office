/**
 * scripts/tests/test-ws-bind.mjs
 * Der WS-Server (src/server/ws-server.js) lauscht nur auf Loopback, ausser WS_BIND_HOST sagt etwas anderes.
 *
 *   1. Repo-Scan: jeder .listen()-Aufruf in JS gibt einen Host mit, und keine Datei mit .listen()
 *      enthaelt '0.0.0.0' oder '::' als String (auch nicht als Rueckfallwert).
 *   2. Echter Start von ws-server.js (nur wenn src/server/node_modules installiert ist):
 *      ohne WS_BIND_HOST → 127.0.0.1, Socket.IO-Handshake klappt, ueber eine Nicht-Loopback-IP
 *      nicht erreichbar; mit WS_BIND_HOST=0.0.0.0 → wieder auf allen Interfaces.
 *
 * Keine DB noetig.
 *
 * Run: node scripts/tests/test-ws-bind.mjs
 */

import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { networkInterfaces, tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const SKIP_DIRS = new Set(['.git', '.context', '.claude', 'node_modules', 'vendor']);
const ALL_INTERFACES = /(['"`])(0\.0\.0\.0|::|\[::\])\1/;

let passed = 0;
let failures = 0;
function check(name, expected, actual) {
    if (JSON.stringify(expected) === JSON.stringify(actual)) { passed++; console.log(`  ok - ${name}`); }
    else { failures++; console.log(`  FAIL - ${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`); }
}

// Argumente eines Aufrufs ab der oeffnenden Klammer, auf oberster Ebene an Kommas getrennt
function callArgs(src, open) {
    const args = [];
    let depth = 0, quote = null, cur = '';
    for (let i = open + 1; i < src.length; i++) {
        const c = src[i];
        if (quote) {
            cur += c;
            if (c === '\\') cur += src[++i];
            else if (c === quote) quote = null;
            continue;
        }
        if (c === '"' || c === "'" || c === '`') { quote = c; cur += c; continue; }
        if ('([{'.includes(c)) depth++;
        if (')]}'.includes(c)) {
            if (depth === 0) { if (cur.trim()) args.push(cur.trim()); return args; }
            depth--;
        }
        if (c === ',' && depth === 0) { args.push(cur.trim()); cur = ''; continue; }
        cur += c;
    }
    return args;
}

function* walk(dir) {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
        if (SKIP_DIRS.has(e.name)) continue;
        const p = join(dir, e.name);
        if (e.isDirectory()) yield* walk(p);
        else if (/\.(js|mjs|cjs)$/.test(e.name)) yield p;
    }
}

// ── 1. Repo-Scan ──
console.log('Repo-Scan');
const listenCalls = [];
const noHost = [];
const allInterfaces = [];
for (const path of walk(root)) {
    const rel = relative(root, path);
    if (rel.startsWith('scripts/tests/')) continue;
    const src = readFileSync(path, 'utf8');
    const re = /\.listen\s*\(/g;
    let m, hasListen = false;
    while ((m = re.exec(src))) {
        hasListen = true;
        const line = src.slice(0, m.index).split('\n').length;
        const args = callArgs(src, m.index + m[0].length - 1);
        listenCalls.push(`${rel}:${line}`);
        // listen(port) oder listen(port, callback) bindet an alle Interfaces
        const host = args[1];
        const objectForm = args.length === 1 && args[0].startsWith('{');
        if (!objectForm && (!host || /^(async\s+)?(function\b|\(?[\w\s,]*\)?\s*=>)/.test(host))) noHost.push(`${rel}:${line}`);
        if (objectForm && !/\bhost\s*:/.test(args[0])) noHost.push(`${rel}:${line}`);
    }
    if (hasListen && ALL_INTERFACES.test(src)) allInterfaces.push(rel);
}
check('listen()-Aufrufe gefunden', true, listenCalls.length > 0);
check('jeder listen()-Aufruf gibt einen Host mit', [], noHost);
check("kein '0.0.0.0' / '::' in Dateien mit listen()", [], allInterfaces);

// ── 2. Echter Start ──
console.log('\nEchter Start von ws-server.js');
const serverDir = join(root, 'src/server');
if (!existsSync(join(serverDir, 'node_modules/socket.io'))) {
    console.log('  skip - src/server/node_modules fehlt (npm ci in src/server/)');
} else {
    const tmp = mkdtempSync(join(tmpdir(), 'ws-bind-test-'));
    process.on('exit', () => rmSync(tmp, { recursive: true, force: true }));
    const envFile = join(tmp, '.env');
    writeFileSync(envFile, 'CHURCH_WS_SECRET=test-secret\n');

    // Nicht-Loopback-IPv4 dieses Rechners (falls vorhanden)
    const lanIp = Object.values(networkInterfaces()).flat()
        .find((a) => a && a.family === 'IPv4' && !a.internal)?.address;

    /**
     * Startet ws-server.js auf freiem Port, wartet auf die "listening on"-Zeile.
     * bindHost undefined = Variable nicht gesetzt.
     */
    function startServer(bindHost) {
        const env = { ...process.env, APP_SECRETS_PATH: envFile, CHURCH_WS_PORT: '0' };
        delete env.WS_BIND_HOST;
        if (bindHost !== undefined) env.WS_BIND_HOST = bindHost;
        const child = spawn(process.execPath, [join(serverDir, 'ws-server.js')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
        return new Promise((ok, fail) => {
            let out = '';
            const timer = setTimeout(() => { child.kill(); fail(new Error('Timeout:\n' + out)); }, 10000);
            const onData = (d) => {
                out += d;
                const m = out.match(/listening on (\S+):(\d+)/);
                if (m) { clearTimeout(timer); ok({ child, host: m[1], port: Number(m[2]) }); }
            };
            child.stdout.on('data', onData);
            child.stderr.on('data', onData);
            child.on('exit', (code) => { clearTimeout(timer); fail(new Error(`beendet (${code}):\n${out}`)); });
        });
    }

    async function reachable(host, port, path = '/health') {
        try {
            const res = await fetch(`http://${host}:${port}${path}`, { signal: AbortSignal.timeout(2000) });
            return { status: res.status, body: await res.text() };
        } catch {
            return null;
        }
    }

    async function stop(s) {
        s.child.removeAllListeners('exit');
        const done = new Promise((r) => s.child.once('exit', r));
        s.child.kill();
        await done;
    }

    const handshake = '/church-ws/socket.io/?EIO=4&transport=polling';

    for (const [label, bindHost] of [['ohne WS_BIND_HOST', undefined], ['WS_BIND_HOST leer', '']]) {
        const s = await startServer(bindHost);
        check(`${label}: lauscht auf 127.0.0.1`, '127.0.0.1', s.host);
        check(`${label}: /health ueber 127.0.0.1`, 200, (await reachable('127.0.0.1', s.port))?.status);
        if (bindHost === undefined) {
            const hs = (await reachable('127.0.0.1', s.port, handshake))?.body ?? '';
            check('Handshake enthaelt sid', true, hs.includes('"sid"'));
            check('Handshake enthaelt upgrades websocket', true, hs.includes('"upgrades":["websocket"]'));
            if (lanIp) check(`ueber ${lanIp} nicht erreichbar`, null, await reachable(lanIp, s.port));
            else console.log('  skip - keine Nicht-Loopback-IPv4 gefunden');
        }
        await stop(s);
    }

    const s = await startServer('0.0.0.0');
    check('WS_BIND_HOST=0.0.0.0: lauscht auf 0.0.0.0', '0.0.0.0', s.host);
    check('WS_BIND_HOST=0.0.0.0: /health ueber 127.0.0.1', 200, (await reachable('127.0.0.1', s.port))?.status);
    if (lanIp) check(`WS_BIND_HOST=0.0.0.0: ueber ${lanIp} erreichbar`, 200, (await reachable(lanIp, s.port))?.status);
    await stop(s);
}

console.log(`\n${passed} passed, ${failures} failed`);
process.exit(failures > 0 ? 1 : 0);
