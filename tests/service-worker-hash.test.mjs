import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, webcrypto } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const source = await readFile(new URL('../sw.js', import.meta.url), 'utf8');
const mainSource = await readFile(new URL('../main.js', import.meta.url), 'utf8');

function digest(bytes) {
    return createHash('sha256').update(bytes).digest('hex');
}

function makeHarness(networkResponse, { putError = null, failPutBeforeRead = false } = {}) {
    const entries = new Map();
    let putCount = 0;
    const cache = {
        async match(request) {
            const item = entries.get(typeof request === 'string' ? request : request.url);
            return item ? new Response(item.bytes.slice(), { status: item.status, headers: item.headers }) : undefined;
        },
        async put(request, response) {
            putCount += 1;
            if (putError && failPutBeforeRead) throw putError;
            const reader = response.body.getReader();
            const chunks = [];
            for (;;) {
                const { done, value } = await reader.read();
                if (done) break;
                chunks.push(value.slice());
            }
            if (putError) throw putError;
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
        fetch: async () => {
            fetchCount += 1;
            return typeof networkResponse === 'function' ? networkResponse() : networkResponse;
        },
        console,
    };
    vm.runInNewContext(source, context, { filename: 'sw.js' });
    return {
        entries,
        get fetchCount() { return fetchCount; },
        get putCount() { return putCount; },
        hash(bytes) {
            context.__hashInput = Uint8Array.from(bytes);
            return vm.runInContext('new Sha256().update(__hashInput).hex()', context);
        },
        split(stream) {
            context.__splitSource = stream;
            return vm.runInContext('teeWithBackpressure(__splitSource)', context);
        },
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

test('the incremental SHA-256 implementation matches the standard SHA-256 vector', () => {
    const harness = makeHarness(streamedResponse([Buffer.from('unused')]));
    assert.equal(
        harness.hash(Buffer.from('abc')),
        'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
});

test('streams and caches bytes only after the complete SHA-256 matches', async () => {
    const chunks = [Buffer.from('first-'), Buffer.from('second-'), Buffer.from('third')];
    const bytes = Buffer.concat(chunks);
    const expected = digest(bytes);
    const harness = makeHarness(() => streamedResponse(chunks));
    const response = await harness.dispatch(`https://horizon.test/game.wasm?v=${expected}`);
    assert.equal(response.status, 200);
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes);
    assert.equal(harness.entries.size, 1, 'only the verified original request is retained');
});

test('accepts the 16-character version prefixes published in build.json', async () => {
    const bytes = Buffer.from('asset using the published short version');
    const expected = digest(bytes).slice(0, 16);
    const harness = makeHarness(() => streamedResponse([bytes.subarray(0, 7), bytes.subarray(7)]));
    const response = await harness.dispatch(`https://horizon.test/game.js?v=${expected}`);
    assert.equal(response.status, 200);
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes);
    assert.equal(harness.entries.size, 1);
});

test('rejects a checksum mismatch by erroring the response stream and never caching it', async () => {
    const harness = makeHarness(() => streamedResponse([Buffer.from('tampered'), Buffer.from(' bytes')]));
    const response = await harness.dispatch(`https://horizon.test/game.wasm?v=${'0'.repeat(64)}`);
    assert.equal(response.status, 200, 'integrity is enforced by the streamed body');
    await assert.rejects(response.arrayBuffer(), /SHA-256/);
    assert.equal(harness.entries.size, 0);
});

test('fails closed for malformed version hashes without fetching', async () => {
    const harness = makeHarness(() => streamedResponse([Buffer.from('body')]));
    const response = await harness.dispatch('https://horizon.test/game.wasm?v=not-a-sha256');
    assert.equal(response.status, 502);
    assert.equal(harness.fetchCount, 0);
    assert.equal(harness.entries.size, 0);
});

test('re-verifies cached data without rewriting it and serves a fresh cache response', async () => {
    const bytes = Buffer.from('previously cached valid body');
    const url = `https://horizon.test/game.wasm?v=${digest(bytes)}`;
    const harness = makeHarness(() => streamedResponse([Buffer.from('network should not be used')]));
    harness.entries.set(url, {
        bytes: Uint8Array.from(bytes), status: 200, headers: [['content-type', 'application/wasm']],
    });
    const response = await harness.dispatch(url);
    assert.equal(response.status, 200);
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes);
    assert.equal(harness.fetchCount, 0);
    assert.equal(harness.putCount, 0, 'a cache hit is verified without a second storage write');
    assert.equal(harness.entries.size, 1);
});

test('serves valid network bytes when Cache.put fails and preserves older cached versions', async () => {
    const oldBytes = Buffer.from('older verified version');
    const oldUrl = `https://horizon.test/game.js?v=${digest(oldBytes)}`;
    const bytes = Buffer.from('new valid version despite quota failure');
    const newUrl = `https://horizon.test/game.js?v=${digest(bytes)}`;
    const harness = makeHarness(() => streamedResponse([bytes.subarray(0, 9), bytes.subarray(9)]), {
        putError: new DOMException('storage quota exceeded', 'QuotaExceededError'),
        failPutBeforeRead: true,
    });
    harness.entries.set(oldUrl, {
        bytes: Uint8Array.from(oldBytes), status: 200, headers: [['content-type', 'text/javascript']],
    });
    const response = await harness.dispatch(newUrl);
    assert.equal(response.status, 200);
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes);
    assert.equal(harness.entries.has(oldUrl), true, 'a cache write failure must not evict older valid content');
    assert.equal(harness.entries.has(newUrl), false, 'failed persistence must not create a cache entry');
});

test('removes a cached entry only when its bytes fail integrity verification', async () => {
    const expectedBytes = Buffer.from('correct content');
    const badBytes = Buffer.from('corrupted content');
    const url = `https://horizon.test/game.js?v=${digest(expectedBytes)}`;
    const harness = makeHarness(() => streamedResponse([expectedBytes]));
    harness.entries.set(url, {
        bytes: Uint8Array.from(badBytes), status: 200, headers: [['content-type', 'text/javascript']],
    });
    const response = await harness.dispatch(url);
    assert.equal(response.status, 200);
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), expectedBytes);
    assert.equal(harness.fetchCount, 1);
    assert.equal(harness.entries.has(url), true, 'the replacement verified response should be cached');
});

test('does not buffer whole bodies or clone the large verified response', () => {
    const verificationSection = source.slice(
        source.indexOf('async function matchesDigest'),
        source.indexOf('async function fresh(event)'),
    );
    assert.doesNotMatch(source, /\.arrayBuffer\s*\(/);
    assert.doesNotMatch(source, /crypto\.subtle\.digest/);
    assert.doesNotMatch(verificationSection, /\.clone\s*\(/);
});

test('the page WASM loader uses the standard SHA-256 round constants', () => {
    assert.match(mainSource, /1508970993,2453635748,2870763221/);
    assert.match(mainSource, /607225278,1426881987,1925078388/);
});


test('published build versions match the checked-in asset bytes', async () => {
    const build = JSON.parse(await readFile(new URL('../build.json', import.meta.url), 'utf8'));
    for (const path of ['pkg/horizon-client.js', 'worker.js', 'fs/manifest.txt']) {
        const bytes = await readFile(new URL(`../${path}`, import.meta.url));
        assert.equal(
            digest(bytes).slice(0, 16),
            build[path],
            `${path} must use the SHA-256 prefix of the exact checked-in bytes`,
        );
    }
});

test('chunk manifest sizes and SHA-256 values match the changed shipped assets', async () => {
    const manifest = JSON.parse(await readFile(new URL('../horizon-chunks.json', import.meta.url), 'utf8'));
    for (const path of ['build.json', 'main.js', 'sw.js', 'pkg/horizon-client.js', 'worker.js', 'fs/manifest.txt']) {
        const bytes = await readFile(new URL(`../${path}`, import.meta.url));
        const entry = manifest.files.find((item) => item.path === path);
        assert.ok(entry, `missing manifest entry for ${path}`);
        assert.equal(entry.size, bytes.byteLength, `${path} size`);
        assert.equal(entry.sha256, digest(bytes), `${path} SHA-256`);
        assert.equal(entry.chunks.length, 1, `${path} should remain a single chunk`);
        assert.equal(entry.chunks[0].size, bytes.byteLength, `${path} chunk size`);
        assert.equal(entry.chunks[0].sha256, digest(bytes), `${path} chunk SHA-256`);
    }
});


test('the two stream consumers apply backpressure to the slower reader', async () => {
    const harness = makeHarness(streamedResponse([Buffer.from('unused')]));
    let pulls = 0;
    const source = new ReadableStream({
        pull(controller) {
            pulls += 1;
            if (pulls <= 2) controller.enqueue(Uint8Array.of(pulls));
            else controller.close();
        },
    }, { highWaterMark: 0 });
    const [client, cache] = harness.split(source);
    const clientReader = client.getReader();
    const cacheReader = cache.getReader();

    const clientFirst = clientReader.read();
    await Promise.resolve();
    assert.equal(pulls, 0, 'the network must wait until both consumers request a chunk');

    const cacheFirst = cacheReader.read();
    const [clientChunk, cacheChunk] = await Promise.all([clientFirst, cacheFirst]);
    assert.deepEqual([...clientChunk.value], [1]);
    assert.deepEqual([...cacheChunk.value], [1]);
    clientChunk.value[0] = 99;
    assert.equal(cacheChunk.value[0], 1, 'the caller cannot mutate the cache verification bytes');
    assert.equal(pulls, 1);

    const [clientSecond, cacheSecond] = await Promise.all([
        clientReader.read(),
        cacheReader.read(),
    ]);
    assert.deepEqual([...clientSecond.value], [2]);
    assert.deepEqual([...cacheSecond.value], [2]);
    assert.equal(pulls, 2);

    const [clientDone, cacheDone] = await Promise.all([
        clientReader.read(),
        cacheReader.read(),
    ]);
    assert.equal(clientDone.done, true);
    assert.equal(cacheDone.done, true);
    assert.equal(pulls, 3);
});
