// SPDX-License-Identifier: MIT
// Copyright (C) 2026 Aditya Salunkhe
import { test, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { brotliDecompressSync, gunzipSync } from "node:zlib";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { serveLocal } from "./serve-local.mjs";

const dir = mkdtempSync(path.join(tmpdir(), "wasmdroid-static-"));
const site = path.join(dir, "site");
const sets = path.join(dir, "sets");
const image = path.join(dir, "android.erofs");
mkdirSync(path.join(site, "assets"), { recursive: true });
mkdirSync(path.join(sets, "v6", "1080", "light"), { recursive: true });
writeFileSync(path.join(site, "_headers"), [
	"/*",
	"  Cross-Origin-Opener-Policy: same-origin",
	"  Cross-Origin-Embedder-Policy: require-corp",
	"  Cross-Origin-Resource-Policy: same-origin",
	"/",
	"  Cache-Control: no-cache",
].join("\n"));
writeFileSync(path.join(site, "index.html"), '<!doctype html><html><head><script type="module" src="/assets/app-abcdefgh.js"></script></head><body></body></html>');
writeFileSync(path.join(site, "assets", "app-abcdefgh.js"), "const x=1;\n".repeat(512));
writeFileSync(path.join(site, "assets", "bytes.bin"), "0123456789abcdef");
writeFileSync(path.join(sets, "v6", "1080", "light", "home.kwsnap.gz"), "snapshot-stream");
writeFileSync(image, "image");

const server = await serveLocal({ site, sets, image, port: 0 });
const PORT = server.address().port;
const ORIGIN = `http://127.0.0.1:${PORT}`;
after(async () => {
	server.closeAllConnections();
	await new Promise((resolve) => server.close(resolve));
	rmSync(dir, { recursive: true, force: true });
});

test("account page is public and Android requires an account session", async () => {
	const account = await rawGet("/account");
	assert.equal(account.status, 200);
	assert.match(account.body.toString(), /Tài khoản WasmDroid/);
	const android = await rawGet("/android.html");
	assert.equal(android.status, 302);
	assert.equal(android.headers.location, "/account?next=/android.html");
});

function rawGet(pathname, headers = {}) {
	return new Promise((resolve, reject) => {
		http.get(`${ORIGIN}${pathname}`, { headers }, (res) => {
			const chunks = [];
			res.on("data", (chunk) => chunks.push(chunk));
			res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
		}).on("error", reject);
	});
}

test("the served page injects the same-origin perf patch without weakening isolation", async () => {
	const page = await rawGet("/");
	const html = page.body.toString();
	assert.equal(page.status, 200);
	assert.ok(html.indexOf('src="/perf-patch.js"') < html.indexOf('type="module"'));
	assert.equal(page.headers["cross-origin-opener-policy"], "same-origin");
	assert.equal(page.headers["cross-origin-embedder-policy"], "require-corp");
	assert.equal(page.headers["cross-origin-resource-policy"], "same-origin");
	const patch = await rawGet("/perf-patch.js");
	assert.equal(patch.status, 200);
	assert.match(patch.headers["content-type"], /javascript/);
	assert.equal(patch.headers["cross-origin-embedder-policy"], "require-corp");
	const compressedPatch = await rawGet("/perf-patch.js", { "accept-encoding": "gzip" });
	assert.equal(compressedPatch.headers["content-encoding"], "gzip");
	assert.match(gunzipSync(compressedPatch.body).toString(), /wasmdroid-perf-v2/);
	const unchanged = await rawGet("/", { "if-none-match": page.headers.etag });
	assert.equal(unchanged.status, 304);
});

test("hashed JS is gzip-compressed at low level and cached immutably", async () => {
	const response = await rawGet("/assets/app-abcdefgh.js", { "accept-encoding": "gzip" });
	assert.equal(response.status, 200);
	assert.equal(response.headers["content-encoding"], "gzip");
	assert.match(response.headers["vary"], /Accept-Encoding/i);
	assert.match(response.headers["cache-control"], /immutable/);
	assert.equal(gunzipSync(response.body).toString(), "const x=1;\n".repeat(512));
	const disabled = await rawGet("/assets/app-abcdefgh.js?perfCompress=0&perfCache=0", { "accept-encoding": "gzip" });
	assert.equal(disabled.headers["content-encoding"], undefined);
	assert.doesNotMatch(disabled.headers["cache-control"], /immutable/);
});

test("Brotli is negotiated when preferred and hashed directories cache immutably", async () => {
	const dir = path.join(site, "assets", "virgl-12345678");
	mkdirSync(dir);
	writeFileSync(path.join(dir, "virgl.mjs"), "export const x=1;\n".repeat(512));
	const response = await rawGet("/assets/virgl-12345678/virgl.mjs", { "accept-encoding": "br, gzip" });
	assert.equal(response.status, 200);
	assert.equal(response.headers["content-encoding"], "br");
	assert.match(response.headers["cache-control"], /immutable/);
	assert.equal(brotliDecompressSync(response.body).toString(), "export const x=1;\n".repeat(512));
});

test("a fresh boot in the served page keeps the phone's data disk", async () => {
	// The release page's minified boot(): a reset call, then the fresh-disk status line.
	const asset = path.join(site, "assets", "android-keepdisk1.js");
	writeFileSync(asset, `var x=1;//return await p(L),Q(\`stage\`,\`booting: \${sx.cpus} CPUs, \${ix} MiB, a fresh data disk (kwdisk:\${L.name}-\${L.version})\`),FS(e)\n`);
	const response = await rawGet("/assets/android-keepdisk1.js");
	const text = response.body.toString();
	assert.equal(response.status, 200);
	assert.match(text, /await Promise\.resolve\(\),Q\(`stage`,`booting: \$\{sx\.cpus\} CPUs, \$\{ix\} MiB, persistent data disk \(kwdisk:\$\{L\.name\}-\$\{L\.version\}\)`\),FS\(e\)/);
	assert.doesNotMatch(text, /await p\(L\),Q\(`stage`/);
	// The rewrite gets its own etag and no immutable cache, so no stale copy outlives it.
	assert.match(response.headers.etag, /-rw1/);
	assert.doesNotMatch(response.headers["cache-control"], /immutable/);
	const unchanged = await rawGet("/assets/android-keepdisk1.js", { "if-none-match": response.headers.etag });
	assert.equal(unchanged.status, 304);
});

test("static byte ranges stream the requested slice and reject unsatisfiable ranges", async () => {
	const partial = await rawGet("/assets/bytes.bin", { range: "bytes=2-5", "accept-encoding": "gzip" });
	assert.equal(partial.status, 206);
	assert.equal(partial.headers["content-range"], "bytes 2-5/16");
	assert.equal(partial.headers["content-encoding"], undefined);
	assert.equal(partial.body.toString(), "2345");
	const unchanged = await rawGet("/assets/bytes.bin", { range: "bytes=0-1", "if-none-match": partial.headers.etag });
	assert.equal(unchanged.status, 304);
	const invalid = await rawGet("/assets/bytes.bin", { range: "bytes=99-" });
	assert.equal(invalid.status, 416);
	assert.equal(invalid.headers["content-range"], "bytes */16");
});

test("snapshot Range requests remain streamed through the checked local bucket", async () => {
	const session = await fetch(`${ORIGIN}/session`, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ token: "XXXX.DUMMY.TOKEN.XXXX" }),
	});
	assert.equal(session.status, 200);
	const cookie = session.headers.get("set-cookie").split(";")[0];
	const partial = await fetch(`${ORIGIN}/lineage/v6/1080/light/home.kwsnap.gz`, {
		headers: { cookie, range: "bytes=1-7" },
	});
	assert.equal(partial.status, 206);
	assert.equal(partial.headers.get("content-range"), "bytes 1-7/15");
	assert.equal(await partial.text(), "napshot");
});
