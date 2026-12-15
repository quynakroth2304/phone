// SPDX-License-Identifier: MIT
// Copyright (C) 2026 Aditya Salunkhe
// Runs wasmdroid on this computer: node local/run.mjs [--all] [--relay-log FILE]
// The first run downloads the release's files (local/release.json: the page, the Android image and the 1080 x 4 CPUs
// phone) into local-data/, checks each one's SHA-256 and unpacks the page; then it serves the page on
// http://127.0.0.1:8497 with the phone's internet through this computer's own connection (serve-local.mjs, wisp.mjs).
// Later runs download nothing. The other phones download when the page asks for one; --all downloads them all now.
// WASMDROID_RELEASE=<folder or URL>: where the release's files come from instead of the GitHub release.
// --relay-log FILE: each internet connection the phone opens (host and port), or refuses, appended to FILE.
// Node 22 or later, no packages.
import { createHash } from "node:crypto";
import { appendFileSync, createReadStream, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { open } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { inflateRawSync } from "node:zlib";

const major = Number(process.versions.node.split(".")[0]);
if (major < 22) {
	console.error(`wasmdroid needs Node 22 or later; this is Node ${process.versions.node}.`);
	process.exit(1);
}
const { fileBucket } = await import("../worker/file-bucket.mjs");
const { serveLocal } = await import("./serve-local.mjs");

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DATA = path.join(path.dirname(HERE), "local-data");
const PORT = Number(process.env.PORT ?? 8497);
const HOST = process.env.BIND_HOST ?? "127.0.0.1";
const PUBLIC_HOST = process.env.RENDER_EXTERNAL_HOSTNAME || process.env.PUBLIC_HOST;
const release = JSON.parse(readFileSync(path.join(HERE, "release.json"), "utf8"));

let args;
try {
	args = parseArgs({ options: { all: { type: "boolean" }, "relay-log": { type: "string" }, help: { type: "boolean", short: "h" } } }).values;
} catch (e) {
	console.error(`${e.message}\nusage: node local/run.mjs [--all] [--relay-log FILE]`);
	process.exit(2);
}
if (args.help) {
	console.log(readFileSync(fileURLToPath(import.meta.url), "utf8").split("\n").slice(2, 10).map((l) => l.replace(/^\/\/ ?/, "")).join("\n"));
	process.exit(0);
}
const from = process.env.WASMDROID_RELEASE || release.url;
const fromUrl = /^https?:\/\//i.test(from);
const source = fromUrl ? (from.endsWith("/") ? from : `${from}/`) : path.resolve(from);

const MB = (n) => `${Math.round(n / 1e6)} MB`;
const tty = process.stdout.isTTY;

// local-data/verified.json: the files already checked (name -> size, mtime, sha256), so a later run does not hash them again.
const VERIFIED = path.join(DATA, "verified.json");
mkdirSync(DATA, { recursive: true });
let verified = {};
try {
	verified = JSON.parse(readFileSync(VERIFIED, "utf8"));
} catch {}
const remember = (f) => {
	const st = statSync(path.join(DATA, f.name));
	verified[f.name] = { size: st.size, mtimeMs: st.mtimeMs, sha256: f.sha256 };
	writeFileSync(VERIFIED, JSON.stringify(verified, null, "\t") + "\n");
};

const sha256Of = (file) => new Promise((resolve, reject) => {
	const h = createHash("sha256");
	createReadStream(file).on("data", (d) => h.update(d)).on("end", () => resolve(h.digest("hex"))).on("error", reject);
});

/** True when local-data holds `f` whole and checked (hashing it once if it is there but not yet recorded). */
async function have(f) {
	const file = path.join(DATA, f.name);
	let st;
	try {
		st = statSync(file);
	} catch {
		return false;
	}
	const v = verified[f.name];
	if (v && v.size === st.size && v.mtimeMs === st.mtimeMs && v.sha256 === f.sha256) return true;
	if (st.size === f.size && (await sha256Of(file)) === f.sha256) {
		remember(f);
		return true;
	}
	rmSync(file, { force: true });
	return false;
}

/**
 * One file's download into local-data (resumed from its .part file), checked against its size and SHA-256 before it
 * takes its name. `bytes` grows as bytes reach the disk; `change()` resolves at the next change; `done` settles last.
 */
function download(f, onProgress = () => {}) {
	const file = path.join(DATA, f.name), part = `${file}.part`;
	const job = { name: f.name, file, part, size: f.size, bytes: 0, ok: false, error: null, waiters: [] };
	const notify = () => {
		for (const w of job.waiters.splice(0)) w();
	};
	job.change = () => new Promise((r) => job.waiters.push(r));
	job.done = (async () => {
		const hash = createHash("sha256");
		let at = existsSync(part) ? statSync(part).size : 0;
		if (at > f.size) at = 0;
		let body;
		// A whole .part file (a run that stopped before the rename) is only checked.
		if (at === f.size) body = [];
		else if (fromUrl) {
			const res = await fetch(source + encodeURIComponent(f.name), { headers: at ? { range: `bytes=${at}-` } : {} });
			if (at && res.status !== 206) at = 0;
			if (!res.ok) throw new Error(`${source}${f.name}: HTTP ${res.status}`);
			body = res.body;
		} else {
			body = createReadStream(path.join(source, f.name), at ? { start: at } : {});
		}
		// The bytes already in the .part file count into the hash first.
		if (at) for await (const d of createReadStream(part, { end: at - 1 })) hash.update(d);
		const fh = await open(part, at ? "r+" : "w");
		try {
			job.bytes = at;
			notify();
			for await (const chunk of body) {
				const d = Buffer.from(chunk);
				if (job.bytes + d.length > f.size) throw new Error(`${f.name}: more than ${f.size} bytes`);
				hash.update(d);
				await fh.write(d, 0, d.length, job.bytes);
				job.bytes += d.length;
				onProgress(job.bytes);
				notify();
			}
		} finally {
			await fh.close();
		}
		if (job.bytes !== f.size) throw new Error(`${f.name}: ${job.bytes} of ${f.size} bytes arrived`);
		if (hash.digest("hex") !== f.sha256) {
			rmSync(part, { force: true });
			throw new Error(`${f.name}: the SHA-256 does not match the release's; the file was deleted`);
		}
		renameSync(part, file);
		remember(f);
		job.ok = true;
		notify();
	})().catch((e) => {
		job.error = e;
		notify();
		throw e;
	});
	return job;
}

/** Downloads `f` before the server starts, with a progress line, trying up to three times (each resumes). */
async function fetchNow(f) {
	for (let attempt = 1; ; attempt++) {
		let shown = -1;
		const job = download(f, (n) => {
			// A terminal gets one line, rewritten at each percent; a log gets a line at each quarter.
			const pct = Math.floor((n / f.size) * 100), step = tty ? pct : Math.floor(pct / 25) * 25;
			if (step === shown) return;
			shown = step;
			if (tty) process.stdout.write(`\r  ${f.name}  ${MB(n)} of ${MB(f.size)}  `);
			else console.log(`  ${f.name}  ${step}%`);
		});
		try {
			await job.done;
			if (tty) process.stdout.write(`\r  ${f.name}  ${MB(f.size)}, checked${" ".repeat(12)}\n`);
			else console.log(`  ${f.name}  checked`);
			return;
		} catch (e) {
			if (tty) process.stdout.write("\n");
			if (e.cause?.message) e.message += ` (${e.cause.message})`;
			if (attempt >= 3 || /SHA-256|more than/.test(e.message)) throw e;
			console.log(`  ${e.message}; trying again`);
		}
	}
}

/** The page's zip into local-data/site, unless the site there is already this zip's. */
function unpackPage() {
	const site = path.join(DATA, "site"), mark = path.join(site, ".page-sha256");
	if (existsSync(mark) && readFileSync(mark, "utf8").trim() === release.page.sha256) return site;
	const zip = readFileSync(path.join(DATA, release.page.name));
	let e = zip.length - 22;
	while (e >= 0 && zip.readUInt32LE(e) !== 0x06054b50) e--;
	if (e < 0) throw new Error(`${release.page.name} is not a zip`);
	const next = `${site}.new`;
	rmSync(next, { recursive: true, force: true });
	mkdirSync(next, { recursive: true });
	let p = zip.readUInt32LE(e + 16);
	for (let i = zip.readUInt16LE(e + 10); i > 0; i--) {
		if (zip.readUInt32LE(p) !== 0x02014b50) throw new Error(`${release.page.name}: a broken central directory`);
		const flags = zip.readUInt16LE(p + 8), method = zip.readUInt16LE(p + 10), packed = zip.readUInt32LE(p + 20), size = zip.readUInt32LE(p + 24);
		const nameLen = zip.readUInt16LE(p + 28), at = zip.readUInt32LE(p + 42);
		const name = zip.toString("utf8", p + 46, p + 46 + nameLen);
		p += 46 + nameLen + zip.readUInt16LE(p + 30) + zip.readUInt16LE(p + 32);
		if (name.endsWith("/")) continue;
		if (name.split("/").some((s) => s === "" || s === "." || s === "..") || /[\\:]/.test(name)) throw new Error(`${release.page.name}: a file name outside the page: ${name}`);
		if (flags & 1 || (method !== 0 && method !== 8)) throw new Error(`${release.page.name}: ${name} is stored in a way this script does not read`);
		const start = at + 30 + zip.readUInt16LE(at + 26) + zip.readUInt16LE(at + 28);
		const raw = zip.subarray(start, start + packed);
		const data = method === 8 ? inflateRawSync(raw) : raw;
		if (data.length !== size) throw new Error(`${release.page.name}: ${name} unpacks to the wrong size`);
		const to = path.join(next, ...name.split("/"));
		mkdirSync(path.dirname(to), { recursive: true });
		writeFileSync(to, data);
	}
	writeFileSync(path.join(next, ".page-sha256"), `${release.page.sha256}\n`);
	rmSync(site, { recursive: true, force: true });
	renameSync(next, site);
	return site;
}

// First: the page, the image and the first phone (every phone with --all).
const now = [release.page, release.image, ...(args.all ? release.phones : release.phones.slice(0, 1)).flatMap((p) => p.files)];
const missing = [];
for (const f of now) if (!(await have(f))) missing.push(f);
if (missing.length) {
	console.log(`Downloading ${missing.length} file${missing.length > 1 ? "s" : ""} (${MB(missing.reduce((n, f) => n + f.size, 0))}) from ${fromUrl ? source : `the folder ${source}`} into ${DATA}:`);
	try {
		for (const f of missing) await fetchNow(f);
	} catch (e) {
		console.error(`\n${e.message}\nRun the same command again to continue.`);
		process.exit(1);
	}
}
const site = unpackPage();

// The phones the page asks for later: downloaded then, both files at once. While one downloads, its answer streams
// from the growing file, and its last byte waits for the SHA-256 check.
const byKey = new Map(release.phones.flatMap((p) => p.files.map((f) => [f.key, { f, phone: p }])));
const ready = new Set(now.map((f) => f.name));
for (const p of release.phones.slice(args.all ? release.phones.length : 1)) for (const f of p.files) if (await have(f)) ready.add(f.name);
const jobs = new Map();
function phoneJob(key) {
	const { phone } = byKey.get(key);
	for (const f of phone.files) {
		if (ready.has(f.name) || jobs.has(f.name)) continue;
		if (![...jobs.keys()].some((n) => phone.files.some((g) => g.name === n))) {
			console.log(`The page asked for the ${phone.label} phone: downloading ${MB(phone.files.reduce((n, g) => n + g.size, 0))}.`);
		}
		const job = download(f);
		jobs.set(f.name, job);
		job.done.then(() => {
			ready.add(f.name);
			if (phone.files.every((g) => ready.has(g.name))) console.log(`The ${phone.label} phone is downloaded and checked.`);
		}, (e) => console.error(`The ${phone.label} phone: ${e.message}${e.cause?.message ? ` (${e.cause.message})` : ""}`)).finally(() => jobs.delete(f.name));
	}
	return jobs.get(byKey.get(key).f.name);
}

function growing(job) {
	let pos = 0, fh = null;
	return new ReadableStream({
		async pull(controller) {
			for (;;) {
				if (job.error) {
					await fh?.close();
					return controller.error(job.error);
				}
				const limit = job.ok ? job.size : Math.min(job.bytes, job.size - 1);
				if (limit > pos) break;
				await job.change();
			}
			if (!fh) {
				try {
					fh = await open(job.part, "r");
				} catch {
					fh = await open(job.file, "r");
				}
			}
			const limit = job.ok ? job.size : Math.min(job.bytes, job.size - 1);
			const buf = Buffer.alloc(Math.min(limit - pos, 1 << 20));
			const { bytesRead } = await fh.read(buf, 0, buf.length, pos);
			pos += bytesRead;
			controller.enqueue(new Uint8Array(buf.buffer, buf.byteOffset, bytesRead));
			if (pos >= job.size) {
				await fh.close();
				controller.close();
			}
		},
		async cancel() {
			await fh?.close();
		},
	});
}

const imagePath = path.join(DATA, release.image.name);
const files = fileBucket((key) => {
	if (/^distros\/android(-[0-9a-f]{16})?\.erofs$/.test(key)) return imagePath;
	const hit = byKey.get(key);
	return hit && ready.has(hit.f.name) ? path.join(DATA, hit.f.name) : null;
});
const pendingEtag = (f) => `"${f.sha256.slice(0, 16)}"`;
const bucket = {
	calls: files.calls,
	async head(key) {
		const hit = byKey.get(key);
		if (!hit || ready.has(hit.f.name)) return files.head(key);
		phoneJob(key);
		return { size: hit.f.size, httpEtag: pendingEtag(hit.f) };
	},
	async get(key, opts = {}) {
		const hit = byKey.get(key);
		if (!hit || ready.has(hit.f.name)) return files.get(key, opts);
		const job = phoneJob(key);
		// A range waits for the whole file; the page reads the phones' files whole.
		if (opts.range) {
			await job.done;
			return files.get(key, opts);
		}
		return { body: growing(job), size: hit.f.size, httpEtag: pendingEtag(hit.f) };
	},
};

const relayLog = args["relay-log"] ? (m) => appendFileSync(args["relay-log"], `${new Date().toISOString()} ${m}\n`) : undefined;
try {
	await serveLocal({ site, port: PORT, host: HOST, publicHost: PUBLIC_HOST, bucket, relayLog });
} catch (e) {
	console.error(e.code === "EADDRINUSE" ? `${HOST}:${PORT} is in use: is wasmdroid already running?` : e.message);
	process.exit(1);
}
console.log(`\nwasmdroid runs on http://${HOST}:${PORT}\nOpen it in Chrome, Edge, Firefox or Opera on this computer. Ctrl+C stops it.`);
process.on("SIGINT", () => process.exit(0));
process.on("SIGTERM", () => process.exit(0));
