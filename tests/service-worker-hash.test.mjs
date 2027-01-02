import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, webcrypto } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const source = await readFile(new URL('../sw.js', import.meta.url), 'utf8');

function digest(bytes) {
    return createHash('sha256').update(bytes).digest('hex');
}

function makeHarness(networkResponse) {
    const entries = new Map();
    const cache = {
        async match(request) {
            const item = entries.get(typeof request === 'string' ? request : request.url);
            return item ? new Response(item.bytes.slice(), { status: item.status, headers: item.headers }) : undefined;
        },
        async put(request, response) {
            const reader = response.body.getReader();
            const chunks = [];
            for (;;) {
                const { done, value } = await reader.read();
                if (done) break;
                chunks.push(value.slice());
            }
            const size = chunks.reduce((total, chunk) => total + chunk.byteLength, 0);
            const bytes = new Uint8Array(size);
            let offset = 0;
            for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
            entries.set(typeof request === 'string' ? request : request.url, {
                bytes, status: response.status, headers: [...response.headers.entries()],
            });
        },
        async delete(request) { return entries.delete(typeof request === 'string' ? request : request.url); },
        async keys() { return [...entries.keys()].map((url) => new Request(url)); },
    };
    let fetchHandler;
    let fetchCount = 0;
    const context = {
        self: { addEventListener(type, callback) { if (type === 'fetch') fetchHandler = callback; }, skipWaiting() {}, clients: { claim() {} } },
        location: { origin: 'https://horizon.test' },
        caches: { async open() { return cache; } },
        crypto: webcrypto,
        URL, Request, Response, Headers, TransformStream, ReadableStream,
        fetch: async () => { fetchCount += 1; return networkResponse; },
        console,
    };
    vm.runInNewContext(source, context, { filename: 'sw.js' });
    return {
        entries,
        get fetchCount() { return fetchCount; },
        async dispatch(url) {
            let result;
            const event = {
                request: new Request(url),
                respondWith(promise) { result = promise; },
                waitUntil(promise) { promise.catch(() => {}); },
            };
            fetchHandler(event);
            return result;
        },
    };
}

function streamedResponse(chunks) {
    return new Response(new ReadableStream({
        start(controller) {
            for (const chunk of chunks) controller.enqueue(new Uint8Array(chunk));
            controller.close();
        },
    }), { headers: { 'Content-Type': 'application/wasm' } });
}

test('streams and caches bytes only after the complete SHA-256 matches', async () => {
    const chunks = [Buffer.from('first-'), Buffer.from('second-'), Buffer.from('third')];
    const bytes = Buffer.concat(chunks);
    const expected = digest(bytes);
    const harness = makeHarness(streamedResponse(chunks));
    const response = await harness.dispatch(`https://horizon.test/game.wasm?v=${expected}`);
    assert.equal(response.status, 200);
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes);
    assert.equal(harness.entries.size, 1, 'only the verified original request is retained');
});

test('rejects a checksum mismatch and leaves no cache entry', async () => {
    const harness = makeHarness(streamedResponse([Buffer.from('tampered'), Buffer.from(' bytes')]));
    const response = await harness.dispatch(`https://horizon.test/game.wasm?v=${'0'.repeat(64)}`);
    assert.equal(response.status, 502);
    assert.equal(harness.entries.size, 0);
});

test('fails closed for malformed version hashes without fetching', async () => {
    const harness = makeHarness(streamedResponse([Buffer.from('body')]));
    const response = await harness.dispatch('https://horizon.test/game.wasm?v=not-a-sha256');
    assert.equal(response.status, 502);
    assert.equal(harness.fetchCount, 0, 'malformed hashes must not trigger a network request');
    assert.equal(harness.entries.size, 0);
});

test('re-verifies cached data incrementally and serves it only after validation', async () => {
    const bytes = Buffer.from('previously cached valid body');
    const harness = makeHarness(streamedResponse([Buffer.from('network should not be used')]));
    harness.entries.set(`https://horizon.test/game.wasm?v=${digest(bytes)}`, {
        bytes: Uint8Array.from(bytes), status: 200, headers: [['content-type', 'application/wasm']],
    });
    const response = await harness.dispatch(`https://horizon.test/game.wasm?v=${digest(bytes)}`);
    assert.equal(response.status, 200);
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes);
    assert.equal(harness.fetchCount, 0, 'a valid cache hit should not fetch from the network');
});

test('does not use whole-body arrayBuffer or non-streaming SubtleCrypto digest', () => {
    assert.doesNotMatch(source, /\.arrayBuffer\s*\(/);
    assert.doesNotMatch(source, /crypto\.subtle\.digest/);
});
