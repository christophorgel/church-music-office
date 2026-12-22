/**
 * scripts/tests/test-fetch-alive.mjs
 * Unit tests for /src/core/fetch-alive.js: a download ends when the server goes quiet, and
 * only then.
 *
 * Run: node scripts/tests/test-fetch-alive.mjs
 */

import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const { fetchJsonWhileAlive } = await import('file://' + resolve(here, '../../src/core/fetch-alive.js'));

let passed = 0;
async function test(name, fn) {
    await fn();
    passed++;
    console.log(`  ok - ${name}`);
}
const wait = ms => new Promise(r => setTimeout(r, ms));
const bytes = text => new TextEncoder().encode(text);

/** A server whose answer arrives after `headersMs`, then one chunk every `chunkMs`. */
function server({ status = 200, chunks = [], headersMs = 0, chunkMs = 0 }) {
    globalThis.fetch = (url, init) => new Promise((ok, fail) => {
        init.signal.addEventListener('abort', () => fail(init.signal.reason));
        setTimeout(() => {
            let i = 0;
            ok({
                ok: status < 300, status,
                body: { getReader: () => ({ read: () => new Promise((res, rej) => {
                    init.signal.addEventListener('abort', () => rej(init.signal.reason));
                    setTimeout(() => res(i < chunks.length ? { done: false, value: chunks[i++] } : { done: true }), chunkMs);
                }) }) },
            });
        }, headersMs);
    });
}

await test('an answer in several chunks is put together, also when a character is split', async () => {
    const all = bytes('{"tables":{"Works":[{"Title":"Grüße"}]}}');
    const cut = all.indexOf(0xc3) + 1;   // between the two bytes of "ü"
    server({ chunks: [all.slice(0, cut), all.slice(cut)] });
    const { response, data } = await fetchJsonWhileAlive('/x', {}, 200);
    assert.equal(response.status, 200);
    assert.deepEqual(data, { tables: { Works: [{ Title: 'Grüße' }] } });
});

await test('a slow download that keeps coming is not cut off', async () => {
    // 6 chunks, 40 ms apart: 240 ms in all, far beyond the 100 ms of quiet that are allowed
    server({ chunks: ['[1,', '2,', '3,', '4,', '5,', '6]'].map(bytes), chunkMs: 40 });
    assert.deepEqual((await fetchJsonWhileAlive('/x', {}, 100)).data, [1, 2, 3, 4, 5, 6]);
});

await test('a server that never answers: given up after the quiet time', async () => {
    server({ headersMs: 5000 });
    const t0 = Date.now();
    await assert.rejects(fetchJsonWhileAlive('/x', {}, 60), /No data from the server/);
    assert.ok(Date.now() - t0 < 1000);
});

await test('an answer that stops halfway: given up as well', async () => {
    server({ chunks: [bytes('[1,')], chunkMs: 5 });
    // the second read() "arrives" only after the quiet time
    const orig = globalThis.fetch;
    globalThis.fetch = async (url, init) => {
        const r = await orig(url, init);
        const reader = r.body.getReader();
        let n = 0;
        r.body.getReader = () => ({ read: () => (n++ === 0 ? reader.read() : new Promise((res, rej) => init.signal.addEventListener('abort', () => rej(init.signal.reason)))) });
        return r;
    };
    await assert.rejects(fetchJsonWhileAlive('/x', {}, 60), /No data from the server/);
});

await test('an error answer is handed back unread', async () => {
    server({ status: 503 });
    const { response, data } = await fetchJsonWhileAlive('/x', {}, 200);
    assert.equal(response.status, 503);
    assert.equal(data, undefined);
});

await test('a response without a readable body (older browsers) is read in one go', async () => {
    globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => ({ a: 1 }) });
    assert.deepEqual((await fetchJsonWhileAlive('/x', {}, 200)).data, { a: 1 });
});

await test('no timer is left running afterwards', async () => {
    server({ chunks: [bytes('[]')] });
    await fetchJsonWhileAlive('/x', {}, 50);
    await wait(120);   // an abort after the end would reject nothing, but must not throw either
});

console.log(`\n${passed} passed`);
