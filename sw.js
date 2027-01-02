// Keeps the game's files for later visits. The large ones, the WebAssembly,
// the boot archive (their hashes from build.json) and the world generator's
// packs (from manifest.txt), are asked for with their content hash (`?v=…`)
// and come from the cache once stored, until a build changes them; the rest goes to the network first and falls back to the cache
// offline. Files the game fetches when it reads them (fs/res/) aren't kept.
// Its answers carry the headers that make the page cross-origin isolated (the
// game's threads share memory only then), for hosts that can't send them.
const CACHE = "horizon";

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

self.addEventListener("fetch", (event) => {
    const url = new URL(event.request.url);
    if (event.request.method !== "GET" || url.origin !== location.origin || url.pathname.includes("/fs/res/")) {
        return;
    }
    event.respondWith((url.searchParams.has("v") ? hashed(event, url) : fresh(event)).then(isolated));
});

function isolated(response) {
    if (response.status === 0 || response.headers.get("Cross-Origin-Embedder-Policy")) return response;
    const headers = new Headers(response.headers);
    headers.set("Cross-Origin-Opener-Policy", "same-origin");
    headers.set("Cross-Origin-Embedder-Policy", "require-corp");
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

const SHA256_K = new Uint32Array([1116352408,1899447441,3049323471,3921009573,961987163,1508970993,2453635748,2870763221,3624381080,310598401,607225278,1426881987,1925078388,2162078206,2614888103,3248222580,3835390401,4022224774,264347078,604807628,770255983,1249150122,1555081692,1996064986,2554220882,2821834349,2952996808,3210313671,3336571891,3584528711,113926993,338241895,666307205,773529912,1294757372,1396182291,1695183700,1986661051,2177026350,2456956037,2730485921,2820302411,3259730800,3345764771,3516065817,3600352804,4094571909,275423344,430227734,506948616,659060556,883997877,958139571,1322822218,1537002063,1747873779,1955562222,2024104815,2227730452,2361852424,2428436474,2756734187,3204031479,3329325298]);
class Sha256 {
 constructor(){this.state=new Uint32Array([0x6a09e667,0xbb67ae85,0x3c6ef372,0xa54ff53a,0x510e527f,0x9b05688c,0x1f83d9ab,0x5be0cd19]);this.buffer=new Uint8Array(64);this.used=0;this.length=0;this.words=new Uint32Array(64);}
 update(bytes){this.length+=bytes.length;let offset=0;if(this.used){const count=Math.min(64-this.used,bytes.length);this.buffer.set(bytes.subarray(0,count),this.used);this.used+=count;offset+=count;if(this.used===64){this.compress(this.buffer,0);this.used=0;}}while(offset+64<=bytes.length){this.compress(bytes,offset);offset+=64;}if(offset<bytes.length){this.buffer.set(bytes.subarray(offset),0);this.used=bytes.length-offset;}return this;}
 compress(bytes,offset){const w=this.words;for(let i=0;i<16;i++){const p=offset+i*4;w[i]=((bytes[p]<<24)|(bytes[p+1]<<16)|(bytes[p+2]<<8)|bytes[p+3])>>>0;}for(let i=16;i<64;i++){const x=w[i-15],y=w[i-2];const s0=((x>>>7)|(x<<25))^((x>>>18)|(x<<14))^(x>>>3);const s1=((y>>>17)|(y<<15))^((y>>>19)|(y<<13))^(y>>>10);w[i]=(w[i-16]+s0+w[i-7]+s1)>>>0;}let [a,b,c,d,e,f,g,h]=this.state;for(let i=0;i<64;i++){const s1=((e>>>6)|(e<<26))^((e>>>11)|(e<<21))^((e>>>25)|(e<<7));const ch=(e&f)^(~e&g);const t1=(h+s1+ch+SHA256_K[i]+w[i])>>>0;const s0=((a>>>2)|(a<<30))^((a>>>13)|(a<<19))^((a>>>22)|(a<<10));const maj=(a&b)^(a&c)^(b&c);const t2=(s0+maj)>>>0;h=g;g=f;f=e;e=(d+t1)>>>0;d=c;c=b;b=a;a=(t1+t2)>>>0;}const s=this.state;s[0]=(s[0]+a)>>>0;s[1]=(s[1]+b)>>>0;s[2]=(s[2]+c)>>>0;s[3]=(s[3]+d)>>>0;s[4]=(s[4]+e)>>>0;s[5]=(s[5]+f)>>>0;s[6]=(s[6]+g)>>>0;s[7]=(s[7]+h)>>>0;}
 hex(){const bits=this.length*8;this.buffer[this.used++]=0x80;if(this.used>56){this.buffer.fill(0,this.used);this.compress(this.buffer,0);this.used=0;}this.buffer.fill(0,this.used,56);const view=new DataView(this.buffer.buffer);view.setUint32(56,Math.floor(bits/0x100000000),false);view.setUint32(60,bits>>>0,false);this.compress(this.buffer,0);return Array.from(this.state,v=>v.toString(16).padStart(8,"0")).join("");}
}

// Hash a cached response without cloning or rewriting it. Cache.match() returns
// a fresh response body, so a verified hit can be matched again for delivery.
async function matchesDigest(response, expected) {
    if (!response.body) return false;
    const reader = response.body.getReader();
    const hash = new Sha256();
    try {
        for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            hash.update(value);
        }
        return hash.hex().startsWith(expected);
    } finally {
        reader.releaseLock();
    }
}

// Split a response stream with backpressure from both consumers. Unlike
// ReadableStream.tee(), this does not let a fast cache writer queue an entire
// large asset in memory while the caller is reading more slowly.
function teeWithBackpressure(stream) {
    const reader = stream.getReader();
    const controllers = [null, null];
    const active = [true, true];
    const pending = [false, false];
    let reading = false;
    let ended = false;

    async function pump() {
        if (reading || ended || !active.every((isActive, index) => !isActive || pending[index])) return;
        reading = true;
        for (let index = 0; index < 2; index++) {
            if (active[index]) pending[index] = false;
        }
        try {
            const { done, value } = await reader.read();
            if (done) {
                ended = true;
                for (let index = 0; index < 2; index++) {
                    if (active[index]) controllers[index].close();
                }
                return;
            }
            if (active[0] && active[1]) {
                controllers[0].enqueue(value);
                controllers[1].enqueue(value.slice());
            } else if (active[0]) {
                controllers[0].enqueue(value);
            } else if (active[1]) {
                controllers[1].enqueue(value);
            }
        } catch (error) {
            ended = true;
            for (let index = 0; index < 2; index++) {
                if (active[index]) controllers[index].error(error);
            }
        } finally {
            reading = false;
            if (!ended) void pump();
        }
    }

    return [0, 1].map((index) => new ReadableStream({
        start(controller) {
            controllers[index] = controller;
        },
        pull() {
            pending[index] = true;
            void pump();
        },
        cancel(reason) {
            active[index] = false;
            pending[index] = false;
            if (!active[0] && !active[1]) {
                ended = true;
                return reader.cancel(reason);
            }
            void pump();
        },
    }, { highWaterMark: 0 }));
}

// Verify network bytes while they stream to the caller. The cache receives a
// second, independently verified branch; Cache.put() commits it only after the
// stream closes successfully. A cache quota/write failure must not break a
// valid download, and neither branch buffers the complete asset in JS memory.
function checkedBody(body, expected) {
    const hash = new Sha256();
    return body.pipeThrough(new TransformStream({
        transform(chunk, controller) {
            hash.update(chunk);
            controller.enqueue(chunk);
        },
        flush() {
            if (!hash.hex().startsWith(expected)) {
                throw new Error("Asset failed SHA-256 verification");
            }
        },
    }));
}

function responseWithBody(response, body) {
    return new Response(body, {
        status: response.status,
        statusText: response.statusText,
        headers: response.headers,
    });
}

async function hashed(event, url) {
    const expected = url.searchParams.get("v")?.toLowerCase() ?? "";
    if (!/^(?:[a-f0-9]{16}|[a-f0-9]{64})$/.test(expected)) {
        return new Response("Invalid asset version hash", { status: 502 });
    }

    let cache = null;
    try {
        cache = await caches.open(CACHE);
    } catch {
        // Cache storage is optional for delivery; integrity is still enforced
        // on the response stream below.
    }

    if (cache) {
        let hit;
        try {
            hit = await cache.match(event.request);
        } catch {
            // A cache read failure is not evidence that the stored bytes are bad.
        }
        if (hit) {
            let valid = null;
            try {
                valid = await matchesDigest(hit, expected);
            } catch {
                // Preserve the entry if reading it failed for a non-integrity reason.
            }
            if (valid === true) {
                try {
                    const freshHit = await cache.match(event.request);
                    if (freshHit) return freshHit;
                } catch {
                    // Fall through to the network without deleting a verified entry.
                }
            } else if (valid === false) {
                try {
                    await cache.delete(event.request);
                } catch {
                    // A failed eviction must not prevent a network recovery attempt.
                }
            }
        }
    }

    const response = await fetch(event.request);
    if (!response.ok) return response;
    if (!response.body) return new Response("Asset has no response body", { status: 502 });

    if (!cache) {
        return responseWithBody(response, checkedBody(response.body, expected));
    }

    const [clientBody, cacheBody] = teeWithBackpressure(response.body);
    const cacheStream = checkedBody(cacheBody, expected);
    const cacheWrite = cache.put(
        event.request,
        responseWithBody(response, cacheStream),
    ).then(async () => {
        const currentUrl = new URL(event.request.url);
        for (const oldRequest of await cache.keys()) {
            const oldUrl = new URL(oldRequest.url);
            if (oldUrl.pathname === currentUrl.pathname &&
                oldUrl.search !== currentUrl.search &&
                !oldUrl.searchParams.has("__horizon_verify")) {
                await cache.delete(oldRequest);
            }
        }
    }).catch(async () => {
        try {
            await cacheStream.cancel();
        } catch {
            // The Cache API may already have consumed or cancelled the stream.
        }
        // A quota or cache-write failure must not turn verified network bytes
        // into a failed download. The caller's independently checked stream
        // remains usable and no unverified cache entry is committed.
    });

    const clientStream = checkedBody(clientBody, expected).pipeThrough(new TransformStream({
        async flush() {
            // Keep the fetch event's response stream alive until the cache
            // branch has either committed or safely failed.
            await cacheWrite;
        },
    }));
    return responseWithBody(response, clientStream);
}

async function fresh(event) {
    const cache = await caches.open(CACHE);
    try {
        // Asks the server whether the browser's copy is still current, so a
        // deploy reaches the page at once: a host that sends no Cache-Control
        // for the page lets the browser keep it by its age alone. A
        // navigation's request can't take options, so it is asked for anew.
        const navigate = event.request.mode === "navigate";
        const response = await (navigate
            ? fetch(event.request.url, { cache: "no-cache", credentials: "same-origin" })
            : fetch(event.request, { cache: "no-cache" }));
        // A navigation can't be answered with a followed redirect.
        if (navigate && response.redirected) return Response.redirect(response.url, 302);
        if (response.ok) event.waitUntil(cache.put(event.request, response.clone()));
        return response;
    } catch (e) {
        const kept = await cache.match(event.request, { ignoreSearch: event.request.mode === "navigate" });
        if (kept) return kept;
        throw e;
    }
}
