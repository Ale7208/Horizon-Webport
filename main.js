// Loads the game, installs the prepared resources and the player's saved
// files in its virtual filesystem, then starts it and keeps saving the
// player's files in the browser's storage (OPFS). A service worker (sw.js)
// keeps the large files for later visits.
if (globalThis.horizonAudioModuleUrl) await import(globalThis.horizonAudioModuleUrl);
else await import("./audio.js"); // before the game's glue, which keeps the AudioContext it finds

const ROOT = ".local/horizon-client/26.4.1";
const status = document.getElementById("status");
const initialStatusMessage = status.textContent;
const statusMessage = document.createElement("span");
statusMessage.textContent = initialStatusMessage;
const statusProgress = document.createElement("div");
statusProgress.className = "status-progress is-indeterminate";
statusProgress.setAttribute("role", "progressbar");
statusProgress.setAttribute("aria-valuemin", "0");
statusProgress.setAttribute("aria-valuemax", "100");
const statusProgressFill = document.createElement("span");
statusProgress.append(statusProgressFill);
status.replaceChildren(statusMessage, statusProgress);

let statusFailed = false;
function setStatus(message, progress = null, showProgress = true) {
    if (statusFailed && showProgress) return;
    if (!showProgress) statusFailed = true;
    statusMessage.textContent = message;
    if (progress == null) {
        statusProgress.classList.add("is-indeterminate");
        statusProgress.removeAttribute("aria-valuenow");
        statusProgressFill.style.width = "35%";
    } else {
        const percent = Math.max(0, Math.min(100, progress * 100));
        statusProgress.classList.remove("is-indeterminate");
        statusProgress.setAttribute("aria-valuenow", String(Math.round(percent)));
        statusProgressFill.style.width = percent + "%";
    }
    statusProgress.hidden = !showProgress || !message;
    status.hidden = !message;
}
const ASSET_BASE = globalThis.horizonAssetBase || new URL("./", import.meta.url).href;
const asset = (path) => new URL(path, ASSET_BASE).href;

// Whether this browser can draw the game; says why not on the page.
async function webgpu() {
    if (!navigator.gpu) {
        setStatus(`Horizon needs WebGPU, which this browser doesn't offer.`, null, false);
        return false;
    }
    if (!(await navigator.gpu.requestAdapter().catch(() => null))) {
        setStatus("Horizon needs WebGPU, and this browser offers it but found no GPU to use " +
            `(it may be switched off, or the graphics driver not supported).`, null, false);
        return false;
    }
    return true;
}

// Starts the service worker and, on a first visit, waits briefly for it to
// take over the page, so the large files it fetches are kept.
// A host that sends no isolation headers (a static host) gets them from the
// service worker: once it is active, a reload through it makes the page
// isolated. That also covers a first install slower than the wait and a hard
// reload, which skips the worker (it never takes over that page).
async function cacheWorker() {
    const workers = navigator.serviceWorker;
    if (!workers || new URL(asset("sw.js")).origin !== location.origin) return;
    const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    let active = false;
    try {
        await workers.register("sw.js");
        if (!workers.controller) {
            await Promise.race([
                new Promise((resolve) => workers.addEventListener("controllerchange", resolve, { once: true })),
                wait(3000),
            ]);
        }
        active = !!workers.controller ||
            (!window.crossOriginIsolated && !!(await Promise.race([workers.ready, wait(30000)]))?.active);
    } catch (e) {
        console.warn(`Horizon: no service worker, files won't be kept for later visits: ${e}`);
        return;
    }
    if (!window.crossOriginIsolated && active && !sessionStorage.getItem("horizon-isolating")) {
        sessionStorage.setItem("horizon-isolating", "1");
        location.reload();
        await new Promise(() => {});
    }
    sessionStorage.removeItem("horizon-isolating");
}

// The large files' and the page's scripts' addresses with their content hash
// (build.json), which the service worker keeps them by. Every file that must
// match the WebAssembly is asked for by its hash, so a browser or CDN cache
// that kept an older one (only the wasm's address changed) can't pair it with
// this build's module.
async function versioned() {
    const files = await fetch(asset("build.json"), { cache: "no-store" })
        .then((r) => (r.ok ? r.json() : {}))
        .catch(() => ({}));
    const at = (path) => (files[path] ? `${asset(path)}?v=${files[path]}` : asset(path));
    // The workers load the same glue as the page (horizon-os's workers.rs).
    const glue = files["pkg/horizon-client.js"];
    globalThis.horizonWorkerScript = glue ? `${asset("worker.js")}?v=${files["worker.js"] ?? ""}&glue=${glue}` : asset("worker.js");
    return { wasm: at("pkg/horizon-client_bg.wasm"), boot: at("fs/boot.tar.gz"), glue: at("pkg/horizon-client.js"),
        manifest: at("fs/manifest.txt") };
}

function countDownloadProgress(response, label) {
    const total = Number(response.headers.get("Content-Length")) || 0;
    let received = 0;
    return response.body.pipeThrough(new TransformStream({
        transform(chunk, controller) {
            received += chunk.byteLength;
            setStatus(label, total ? received / total : null);
            controller.enqueue(chunk);
        },
        flush() { setStatus("Loading the game…"); },
    }));
}

async function download(url, label) {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`${url}: ${response.status} ${response.statusText}`);
    return countDownloadProgress(response, label);
}



const SHA256_K = new Uint32Array([1116352408,1899447441,3049323471,3921009573,961987163,1508970993,2453635748,2870763221,3624381080,310598401,607225278,1426881987,1925078388,2162078206,2614888103,3248222580,3835390401,4022224774,264347078,604807628,770255983,1249150122,1555081692,1996064986,2554220882,2821834349,2952996808,3210313671,3336571891,3584528711,113926993,338241895,666307205,773529912,1294757372,1396182291,1695183700,1986661051,2177026350,2456956037,2730485921,2820302411,3259730800,3345764771,3516065817,3600352804,4094571909,275423344,430227734,506948616,659060556,883997877,958139571,1322822218,1537002063,1747873779,1955562222,2024104815,2227730452,2361852424,2428436474,2756734187,3204031479,3329325298]);
class Sha256 {
 constructor(){this.state=new Uint32Array([0x6a09e667,0xbb67ae85,0x3c6ef372,0xa54ff53a,0x510e527f,0x9b05688c,0x1f83d9ab,0x5be0cd19]);this.buffer=new Uint8Array(64);this.used=0;this.length=0;this.words=new Uint32Array(64);}
 update(bytes){this.length+=bytes.length;let offset=0;if(this.used){const count=Math.min(64-this.used,bytes.length);this.buffer.set(bytes.subarray(0,count),this.used);this.used+=count;offset+=count;if(this.used===64){this.compress(this.buffer,0);this.used=0;}}while(offset+64<=bytes.length){this.compress(bytes,offset);offset+=64;}if(offset<bytes.length){this.buffer.set(bytes.subarray(offset),0);this.used=bytes.length-offset;}return this;}
 compress(bytes,offset){const w=this.words;for(let i=0;i<16;i++){const p=offset+i*4;w[i]=((bytes[p]<<24)|(bytes[p+1]<<16)|(bytes[p+2]<<8)|bytes[p+3])>>>0;}for(let i=16;i<64;i++){const x=w[i-15],y=w[i-2];const s0=((x>>>7)|(x<<25))^((x>>>18)|(x<<14))^(x>>>3);const s1=((y>>>17)|(y<<15))^((y>>>19)|(y<<13))^(y>>>10);w[i]=(w[i-16]+s0+w[i-7]+s1)>>>0;}let [a,b,c,d,e,f,g,h]=this.state;for(let i=0;i<64;i++){const s1=((e>>>6)|(e<<26))^((e>>>11)|(e<<21))^((e>>>25)|(e<<7));const ch=(e&f)^(~e&g);const t1=(h+s1+ch+SHA256_K[i]+w[i])>>>0;const s0=((a>>>2)|(a<<30))^((a>>>13)|(a<<19))^((a>>>22)|(a<<10));const maj=(a&b)^(a&c)^(b&c);const t2=(s0+maj)>>>0;h=g;g=f;f=e;e=(d+t1)>>>0;d=c;c=b;b=a;a=(t1+t2)>>>0;}const s=this.state;s[0]=(s[0]+a)>>>0;s[1]=(s[1]+b)>>>0;s[2]=(s[2]+c)>>>0;s[3]=(s[3]+d)>>>0;s[4]=(s[4]+e)>>>0;s[5]=(s[5]+f)>>>0;s[6]=(s[6]+g)>>>0;s[7]=(s[7]+h)>>>0;}
 hex(){const bits=this.length*8;this.buffer[this.used++]=0x80;if(this.used>56){this.buffer.fill(0,this.used);this.compress(this.buffer,0);this.used=0;}this.buffer.fill(0,this.used,56);const view=new DataView(this.buffer.buffer);view.setUint32(56,Math.floor(bits/0x100000000),false);view.setUint32(60,bits>>>0,false);this.compress(this.buffer,0);return Array.from(this.state,v=>v.toString(16).padStart(8,"0")).join("");}
}
// Loads WebAssembly directly when unsplit, or streams verified parts when
// the upload was split to fit GitHub's per-file size limit.
async function loadWasm(url) {
    let manifest = null;
    try {
        const response = await fetch(asset("horizon-chunks.json"), { cache: "no-store" });
        if (!response.ok) throw new Error(`manifest request failed: ${response.status}`);
        manifest = await response.json();
    } catch (error) {
        console.warn("Horizon: chunk manifest unavailable; loading the original WASM file.", error);
    }
    const entry = Array.isArray(manifest?.files)
        ? manifest.files.find((file) => file.path === "pkg/horizon-client_bg.wasm")
        : null;
    const direct = async () => {
        const response = await fetch(url, { cache: globalThis.horizonPrivate ? "no-store" : "default" });
        if (!response.ok) throw new Error(`WASM download failed: ${response.status} ${response.statusText}`);
        return new Response(countDownloadProgress(response, "Loading the game…"), {
            status: response.status,
            statusText: response.statusText,
            headers: response.headers,
        });
    };
    if (!entry || !Array.isArray(entry.chunks) || entry.chunks.length <= 1) return direct();

    if (!Number.isSafeInteger(entry.size) || entry.size <= 0 ||
        !/^[a-f0-9]{64}$/i.test(entry.sha256 ?? "")) {
        throw new Error("WASM manifest metadata is invalid");
    }
    const requestedHash = new URL(url, import.meta.url).searchParams.get("v");
    if (requestedHash && !entry.sha256.toLowerCase().startsWith(requestedHash.toLowerCase())) {
        throw new Error("WASM chunk manifest does not match the requested build");
    }
    const totalSize = entry.chunks.reduce((sum, part) => {
        if (!Number.isSafeInteger(part.size) || part.size <= 0 ||
            typeof part.path !== "string" ||
            !/^[A-Za-z0-9._/-]+$/.test(part.path) ||
            part.path.startsWith("/") ||
            part.path.split("/").some((segment) => !segment || segment === "." || segment === "..") ||
            !/^[a-f0-9]{64}$/i.test(part.sha256 ?? "")) {
            throw new Error("WASM chunk manifest entry is invalid");
        }
        return sum + part.size;
    }, 0);
    if (totalSize !== entry.size) throw new Error("WASM chunk sizes do not match the original file size");

    let index = 0;
    let received = 0;
    let reader = null;
    let partHash = null;
    let partReceived = 0;
    const wholeHash = new Sha256();
    const stream = new ReadableStream({
        async pull(controller) {
            try {
                // Keep advancing across verified part boundaries in this same
                // pull. Returning without enqueueing or closing can strand a
                // pending consumer read and hang WebAssembly startup.
                for (;;) {
                    if (index >= entry.chunks.length) {
                        if (received !== entry.size) throw new Error("Reconstructed WASM has an invalid size");
                        if (wholeHash.hex() !== entry.sha256.toLowerCase()) {
                            throw new Error("Reconstructed WASM failed SHA-256 verification");
                        }
                        controller.close();
                        return;
                    }
                    const part = entry.chunks[index];
                    if (!reader) {
                        const response = await fetch(`${asset(part.path)}?v=${part.sha256}`, { cache: globalThis.horizonPrivate ? "no-store" : "default" });
                        if (!response.ok) throw new Error(`WASM part ${index + 1} failed: ${response.status} ${response.statusText}`);
                        if (!response.body) throw new Error(`WASM part ${index + 1} has no response body`);
                        reader = response.body.getReader();
                        partHash = new Sha256();
                        partReceived = 0;
                    }
                    // Forward and hash network-sized buffers without buffering
                    // an entire 50 MiB part before WebAssembly can consume it.
                    const { done, value } = await reader.read();
                    if (done) {
                        if (partReceived !== part.size) throw new Error(`WASM part ${index + 1} has an invalid size (${partReceived}, expected ${part.size})`);
                        if (partHash.hex() !== part.sha256.toLowerCase()) throw new Error(`WASM part ${index + 1} failed SHA-256 verification`);
                        reader = null;
                        partHash = null;
                        index += 1;
                        continue;
                    }
                    partReceived += value.byteLength;
                    received += value.byteLength;
                    if (partReceived > part.size || received > entry.size) throw new Error(`WASM part ${index + 1} exceeds its declared size`);
                    setStatus("Loading the game…", received / entry.size);
                    partHash.update(value);
                    wholeHash.update(value);
                    controller.enqueue(value);
                    return;
                }
            } catch (error) {
                await reader?.cancel(error).catch(() => {});
                controller.error(error);
            }
        },
        async cancel(reason) {
            await reader?.cancel(reason);
        },
    });
    return new Response(stream, { headers: { "Content-Type": "application/wasm" } });
}

// The player's files (options, saves) live under this folder of the
// origin's private file system, laid out as in the virtual filesystem. Where
// that is refused, in IndexedDB instead, one record per path.
async function savedRoot() {
    try {
        return await (await navigator.storage.getDirectory()).getDirectoryHandle("horizon", { create: true });
    } catch (e) {
        try {
            return await idbOpen();
        } catch (e2) {
            console.warn(`Horizon: no browser storage, nothing will be saved: ${e}; ${e2}`);
            return null;
        }
    }
}

function idbRequest(request) {
    return new Promise((resolve, reject) => {
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
    });
}

function idbOpen() {
    const request = indexedDB.open("horizon", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("files");
    return idbRequest(request);
}

// A path's record: { data, modified } for a file, { data: null } for a folder.
// On a page without shared memory the page holds the worlds itself, outside the
// module's memory, for the server's worker and to list them (hold).
async function idbLoad(glue, db) {
    const files = db.transaction("files").objectStore("files");
    const [paths, records] = await Promise.all([idbRequest(files.getAllKeys()), idbRequest(files.getAll())]);
    // In key order: a folder before what it holds.
    paths.forEach((path, i) => {
        const { data, modified } = records[i];
        if (data && holds(path)) hold(glue, path, data, modified);
        else if (data) glue.horizon_install_saved_file(path, data, modified);
        else glue.horizon_install_saved_dir(path);
    });
    return records.filter((r) => r.data).length;
}

// Whether a saved file stays in the page's own memory: a world's.
const holds = (path) => !!globalThis.horizonPrivate && path.startsWith("/saves/");
function hold(glue, path, data, modified) {
    globalThis.horizonHeld.set(path, { bytes: data, size: data.length });
    glue.horizon_put_held(path, data.length, modified);
}

async function idbApply(db, path, kind, data) {
    const transaction = db.transaction("files", "readwrite");
    const files = transaction.objectStore("files");
    if (kind !== "dir") files.delete(IDBKeyRange.bound(`${path}/`, `${path}/\uffff`));
    if (kind === "gone") files.delete(path);
    else files.put(kind === "file" ? { data, modified: Date.now() } : { data: null }, path);
    await new Promise((resolve, reject) => {
        transaction.oncomplete = resolve;
        transaction.onerror = transaction.onabort = () => reject(transaction.error);
    });
}

async function loadSaved(glue, dir, path) {
    if (dir instanceof IDBDatabase) return idbLoad(glue, dir);
    let files = 0;
    for await (const [name, handle] of dir.entries()) {
        const at = `${path}/${name}`;
        if (handle.kind === "directory") {
            glue.horizon_install_saved_dir(at);
            files += await loadSaved(glue, handle, at);
        } else {
            const file = await handle.getFile();
            const data = new Uint8Array(await file.arrayBuffer());
            if (holds(at)) hold(glue, at, data, file.lastModified);
            else glue.horizon_install_saved_file(at, data, file.lastModified);
            files += 1;
        }
    }
    return files;
}

// The folder holding `parts`, made when `create`; null when it's missing.
async function folder(root, parts, create) {
    let dir = root;
    for (const part of parts) {
        try {
            dir = await dir.getDirectoryHandle(part, { create });
        } catch (e) {
            if (create && e.name === "TypeMismatchError") {
                // A file where a folder goes now.
                await dir.removeEntry(part);
                dir = await dir.getDirectoryHandle(part, { create });
            } else if (e.name === "NotFoundError") {
                return null;
            } else {
                throw e;
            }
        }
    }
    return dir;
}

// The files the world's server wrote in its worker (helper.js): held here at
// once, so the world is as it left it when it opens again, then stored.
function programSaves(glue, root) {
    globalThis.horizonProgramSaved = (changes) => {
        for (const [path, kind, data] of changes) {
            if (kind === "file") hold(glue, path, data, Date.now());
            else glue.horizon_put_change(path, kind);
        }
        if (!root) return;
        written.push(...changes);
        saveChanges(glue, root);
    };
}

async function apply(root, path, kind, data) {
    if (root instanceof IDBDatabase) return idbApply(root, path, kind, data);
    const parts = path.split("/").filter(Boolean);
    if (kind === "gone") {
        const dir = await folder(root, parts.slice(0, -1), false);
        await dir?.removeEntry(parts.at(-1), { recursive: true }).catch((e) => {
            if (e.name !== "NotFoundError") throw e;
        });
    } else if (kind === "file") {
        const dir = await folder(root, parts.slice(0, -1), true);
        const name = parts.at(-1);
        let handle;
        try {
            handle = await dir.getFileHandle(name, { create: true });
        } catch (e) {
            if (e.name !== "TypeMismatchError") throw e;
            // A folder where a file goes now.
            await dir.removeEntry(name, { recursive: true });
            handle = await dir.getFileHandle(name, { create: true });
        }
        // Written to a scratch file and swapped in on close: never half a file.
        const writable = await handle.createWritable();
        await writable.write(data);
        await writable.close();
    } else {
        if (kind === "cleardir") {
            const dir = await folder(root, parts.slice(0, -1), false);
            await dir?.removeEntry(parts.at(-1), { recursive: true }).catch(() => {});
        }
        await folder(root, parts, true);
    }
}

// Saves what the game changed since the last time, one batch at a time.
let saving = null;
const written = []; // by a program in a helper, already in place here
function saveChanges(glue, root) {
    saving ??= (async () => {
        for (const [path, kind, data] of [...written.splice(0), ...glue.horizon_take_changes()]) {
            try {
                await apply(root, path, kind, data);
            } catch (e) {
                console.error(`Horizon: could not save ${path}: ${e}`);
            }
        }
    })().finally(() => {
        saving = null;
    });
    return saving;
}

// The game's glue, its module and the resources, from the server.
async function served() {
    await cacheWorker();
    // The game's threads share memory, which browsers allow only on a
    // cross-origin isolated page.
    if (!window.crossOriginIsolated) throw new Error("the page can't share memory with the game's threads");
    const files = await versioned();
    setStatus("Loading the game…");
    // The resources download and unpack while the module downloads and
    // compiles (a first visit waited for one, then the other).
    const tar = download(files.boot, "Downloading resources")
        .then((gz) => new Response(gz.pipeThrough(new DecompressionStream("gzip"))).arrayBuffer());
    const manifest = fetch(files.manifest).then((r) => {
        if (!r.ok) throw new Error("Resource manifest download failed: " + r.status + " " + r.statusText);
        return r.text();
    });
    // A failure while the module loads leaves these unread: not unhandled.
    tar.catch(() => {});
    manifest.catch(() => {});
    const wasm = loadWasm(files.wasm);
    wasm.catch(() => {});
    const glue = await import(files.glue);
    globalThis.horizon = glue; // horizon.horizon_status() and the like, from the console
    // Runs the game's main, which only registers the game to start.
    await glue.default({ module_or_path: await wasm });
    return { glue, tar: new Uint8Array(await tar), manifest: await manifest, base: "fs/res/" };
}

// The files of a tar archive, by path. The bytes stay here, outside the
// module's memory, which never shrinks: the game reads a file from here when
// it needs it (horizon-os's fs.rs).
function untar(tar) {
    const files = new Map();
    const text = new TextDecoder();
    const field = (at, length) => {
        const bytes = tar.subarray(at, at + length);
        const end = bytes.indexOf(0);
        return text.decode(end < 0 ? bytes : bytes.subarray(0, end));
    };
    let long = null; // a GNU long name, for the entry after it
    for (let at = 0; at + 512 <= tar.length && tar[at]; ) {
        const length = Number.parseInt(field(at + 124, 12).trim() || "0", 8);
        const kind = String.fromCharCode(tar[at + 156]);
        const data = tar.subarray(at + 512, at + 512 + length);
        if (kind === "L") {
            long = field(at + 512, length);
        } else {
            if (kind === "0" || kind === "\0") files.set(long ?? field(at, 100), { bytes: data, size: length });
            long = null;
        }
        at += 512 + Math.ceil(length / 512) * 512;
    }
    return files;
}

// The files the one file holds (package.py), by path: a list of their paths,
// sizes and packed sizes, then each one's bytes, deflated where that is
// shorter. They stay packed until the game reads them: most of 120 MB is
// tables it reads once.
function unpack(all) {
    const length = new DataView(all.buffer, all.byteOffset, 4).getUint32(0, true);
    let at = 4 + length;
    const files = new Map();
    for (const line of new TextDecoder().decode(all.subarray(4, at)).split("\n")) {
        const [path, size, packed] = line.split("\t");
        files.set(path, { bytes: all.subarray(at, at + Number(packed)), size: Number(size) });
        at += Number(packed);
    }
    return files;
}

// A page opened from disk can't share memory with workers. The game then runs
// on this page, and hands what can be cut in pieces to helpers, workers with a
// memory of their own (horizon-os's helpers.rs, helper.js).
// `horizonOffline` holds what the one file has inside it (package.py): the
// module, the glue's and the helper's text, and the resources.
async function offline(files) {
    if (!WebAssembly.Suspending) {
        throw new Error("this file needs a newer browser (Chrome or Edge 137, or one built on them)");
    }
    // Before the glue loads: its snippets ask.
    globalThis.horizonPrivate = true;
    const script = (text) => URL.createObjectURL(new Blob([text], { type: "text/javascript" }));
    setStatus("Loading the game…");
    const boot = files.boot().then((b) => new Uint8Array(b));
    const manifest = files.manifest ? await files.manifest() : null;
    const resourceBase = files.base ?? asset("fs/res/");
    const helperText = manifest
        ? files.helper.replace(
            "let glue = null;",
            "const RESOURCE_MANIFEST = " + JSON.stringify(manifest) + ";\n" +
            "const RESOURCE_BASE = " + JSON.stringify(resourceBase) + ";\n" +
            "const RESOURCE_ROOT = " + JSON.stringify(ROOT) + ";\nlet glue = null;"
        )
        : files.helper;
    globalThis.horizonHelperGlue = { text: files.glue };
    globalThis.horizonHelperText = helperText;
    globalThis.horizonHelperScript = script(helperText);
    const glue = await import(script(files.glue));
    globalThis.horizon = glue;
    await glue.default({ module_or_path: await files.module() });
    const held = globalThis.horizonOffline ? unpack(await boot) : untar(await boot);
    // Made on the machine that prepared the resources, whose folder it names: never used here.
    held.delete("horizon-data.bin");
    // Add files that a page opening this one in its place supplied.
    for (const [path, file] of globalThis.horizonExtraFiles ?? []) held.set(path, file);
    globalThis.horizonExtraFiles = undefined;
    globalThis.horizonHeld = held;
    return { glue, install: () => {
        const installed = glue.horizon_install_held(ROOT);
        if (manifest) glue.horizon_install_manifest(ROOT, resourceBase, manifest);
        return installed;
    } };
}

// `offline`'s files from the server, to try it without packing: ?private
async function unpacked() {
    const get = async (path) => {
        const response = await fetch(asset(path), { cache: "no-store" });
        if (!response.ok) throw new Error("Could not download " + path + ": " + response.status);
        return response;
    };
    let glue = await (await get("pkg/horizon-client.js")).text();
    const snippetUrls = new Map();
    // Rewrite only JavaScript module specifiers. Keep the unversioned string
    // keys used by WebAssembly's imports object exactly as generated.
    const imports = [...glue.matchAll(/\bfrom\s*(['"])\.\/snippets\/([^'"]+)\1/g)];
    for (const [, quote, relative] of imports) {
        const path = "pkg/snippets/" + relative;
        let moduleUrl = snippetUrls.get(path);
        if (!moduleUrl) {
            const response = await get(path);
            moduleUrl = URL.createObjectURL(new Blob([await response.text()], { type: "text/javascript" }));
            snippetUrls.set(path, moduleUrl);
        }
        const escaped = ("./snippets/" + relative).replace(/[./?]/g, "\\$&");
        const pattern = new RegExp("(\\bfrom\\s*)(['\"])" + escaped + "\\2", "g");
        glue = glue.replace(pattern, (_, prefix, delimiter) => prefix + delimiter + moduleUrl + delimiter);
    }
    return offline({
        glue,
        helper: await (await get("helper.js")).text(),
        module: async () => loadWasm(asset("pkg/horizon-client_bg.wasm")),
        boot: async () => {
            const response = await get("fs/boot.tar.gz");
            return new Response(countDownloadProgress(response, "Downloading resources")
                .pipeThrough(new DecompressionStream("gzip"))).arrayBuffer();
        },
        manifest: async () => (await get("fs/manifest.txt")).text(),
        base: asset("fs/res/"),
    });
}

async function installServed() {
    const { glue, tar, manifest, base } = await served();
    return { glue, install: () => {
        const installed = glue.horizon_install_tar(ROOT, tar);
        glue.horizon_install_manifest(ROOT, base, manifest);
        return installed;
    } };
}

// The benchmark's progress and result (web_bench.rs), over the game.
let benchPanel = null;
globalThis.horizonBenchSaid = (text, done) => {
    if (!benchPanel) {
        benchPanel = document.createElement("pre");
        benchPanel.style.cssText = "position:fixed;left:8px;top:8px;margin:0;padding:10px 12px;z-index:9;" +
            "background:#000c;color:#eee;font:13px/1.5 ui-monospace,monospace;user-select:text;pointer-events:none";
        document.body.append(benchPanel);
    }
    const r = done ? JSON.parse(text) : null;
    benchPanel.replaceChildren(done ? benchReport(r) : `Benchmark: ${text}`);
    if (!done) return;
    globalThis.horizonBenchResult = r;
    console.log(benchPanel.textContent);
    const button = (label, act) => {
        const b = document.createElement("button");
        b.textContent = label;
        b.style.cssText = "margin:8px 8px 0 0;font:inherit;pointer-events:auto";
        b.onclick = act;
        return b;
    };
    const report = benchPanel.textContent;
    benchPanel.append("\n",
        button("Copy", () => navigator.clipboard.writeText(report)),
        button("Run again", () => globalThis.horizon.horizon_bench(!r.ground)),
        button("Close", () => { benchPanel.remove(); benchPanel = null; }));
    // The game holds the pointer.
    document.exitPointerLock();
};

function benchReport(r) {
    const n = (v, digits = 1) => (v == null ? "-" : v.toFixed(digits));
    const row = (cells) => cells.map((c, i) => (i ? String(c).padStart(9) : c.padEnd(14))).join("");
    const turn = (name, t) =>
        row([name, n(t.avg_fps, 0), n(t.low_1pct_fps, 0), n(t.p50_ms), n(t.p99_ms), n(t.cpu?.avg_ms), n(t.gpu?.avg_ms)]);
    const { size, render_distance: distance, chunks } = r.setup;
    return [
        `Horizon benchmark: ${globalThis.horizonPrivate ? "one page with helpers" : "shared memory"}, ` +
            `${size?.join("x") ?? "?"}, ${distance} chunks (${chunks} loaded), ${navigator.hardwareConcurrency} threads`,
        ...(r.loaded ? [] : ["The world was still loading: the figures are too low."]),
        "",
        ...(r.ground ? [
            row(["", "FPS", "1% low", "p50 ms", "p99 ms", "CPU ms", "GPU ms"]),
            turn("On the ground", r.ground),
            turn("From above", r.above),
            "",
        ] : []),
        `Meshing the view again: ${r.mesh.done ? "" : "over "}${n(r.mesh.mesh_seconds, 2)} s ` +
            `(${r.mesh.sections} sections), ` +
            `longest frame ${n(r.mesh.max_ms, 0)} ms`,
    ].join("\n");
}

async function main() {
    if (!(await webgpu())) return;
    const asked = new URLSearchParams(location.search).has("private") || globalThis.horizonForcePrivate === true;
    const { glue, install } = globalThis.horizonOffline ? await offline(globalThis.horizonOffline)
        : asked ? await unpacked() : await installServed();
    setStatus("Installing resources…");
    const t0 = performance.now();
    const installed = install();
    console.log(`Horizon: ${installed} files installed in ${Math.round(performance.now() - t0)} ms`);

    const root = await savedRoot();
    programSaves(glue, root);
    if (root) {
        const t1 = performance.now();
        const saved = await loadSaved(glue, root, "");
        console.log(`Horizon: ${saved} saved files loaded in ${Math.round(performance.now() - t1)} ms`);
        setInterval(() => saveChanges(glue, root), 2000);
        document.addEventListener("visibilitychange", () => {
            if (document.hidden) saveChanges(glue, root);
        });
        addEventListener("pagehide", () => saveChanges(glue, root));
    }

    setStatus("Loading resources…");
    // Let the status paint before the game blocks the page while it loads.
    await new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)));
    setStatus("");
    // The game's command-line arguments, from the address: ?args=--world%20T
    const args = (new URLSearchParams(location.search).get("args") ?? "").split(" ").filter(Boolean);
    const bench = new URLSearchParams(location.search).get("bench");
    if (bench !== null) glue.horizon_bench(bench === "mesh");
    try {
        glue.horizon_start(args);
    } catch (e) {
        // winit leaves Rust's stack by throwing once its event loop is set up.
        if (!String(e).includes("Using exceptions for control flow")) throw e;
    }
}

main().catch((e) => {
    console.error(e);
    // The game's workers share memory, which browsers allow only on a
    // cross-origin isolated page.
    const isolation = window.crossOriginIsolated || globalThis.horizonPrivate ? "" :
        "\n\nThe page isn't cross-origin isolated: its server must send " +
        "Cross-Origin-Opener-Policy: same-origin and Cross-Origin-Embedder-Policy: require-corp.";
    setStatus(`Horizon could not start:\n${e}${isolation}`, null, false);
});
