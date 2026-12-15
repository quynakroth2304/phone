// The local copy of the Cloudflare setup on 127.0.0.1:8497 (PORT overrides): site/dist as Workers
// static assets (headers from its _headers) and /lineage/*, /files/* through
// worker/worker.mjs over a stand-in bucket on local files.
// Speaks like the production Worker where the page can tell: POST /session (the Turnstile test key's dummy token) sets
// the signed `wd` cookie; /files/* and /lineage/* except *.json need it (403, decided by worker.mjs itself); x-wasmdroid: 1 on the Worker's answers
// only (not on /lineage/**.json, which production serves as static assets: from the site when it has them, else the sets).
// /wisp/ is the local relay (wisp.mjs): the phone's internet through this computer's own connection, for the page's own
// origin only (a browser sends it with every WebSocket), so no other page open in the browser can use it.
// STOP=1 or the file local/stop.now (checked on every request): every Worker path answers Cloudflare's own over-limit
// page (429 "error code: 1027", no x-wasmdroid marker); static paths still serve.
// /__log (every request: time, host, url, range), /__stats and /__reset (local only) report and clear the Worker request count.
// /share/<room>: the meeting point as the Worker and its Durable Object run it: worker.mjs's shareRefusal (no rate
// limits), then one share-room.mjs Room per room id in memory, over V/test/ws-server.ts (binary frames of UTF-8 text);
// ice [] (no STUN, so local pages stay offline; the Worker's rooms hand out Cloudflare's). Rooms keep nothing; an ended
// one stays STALL_MS for a gone side's way back (the refuse or cancel queued for it), then goes. /share/ requests are
// not in /__log. /__share (local only) plays the network or an attacker: ?join=MS, tamper=hello|sdp for the next room a
// send opens; close=send|get drops that side's sockets in every live room now. SHARE_LOG (env file): a line per connect and
// per message (time, the room's first 8, side, type), no contents, no addresses. V = env V_DIR, else the unkernel submodule;
// it is loaded at the first /share/ upgrade, so local/run.mjs (no Share) needs no submodule.
// Run alone (local.sh) it takes its settings from the environment; local/run.mjs imports serveLocal().
import http from "node:http";
import { createHmac, randomBytes } from "node:crypto";
import { appendFileSync, createReadStream, existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Readable } from "node:stream";
import worker, { roomOf, shareRefusal } from "../worker/worker.mjs";
import { Room, STALL_MS } from "../worker/share-room.mjs";
import { fileBucket } from "../worker/file-bucket.mjs";
import { acceptWisp } from "./wisp.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const R = path.dirname(HERE);
const V = process.env.V_DIR ? path.resolve(process.env.V_DIR) : path.join(R, "unkernel");
let wsServer = null;
const acceptWebSocket = async () => (wsServer ??= await import(pathToFileURL(path.join(V, "test/ws-server.ts")).href)).acceptWebSocket;
const ISOLATION = {
	"cross-origin-opener-policy": "same-origin",
	"cross-origin-embedder-policy": "require-corp",
	"cross-origin-resource-policy": "same-origin",
};
const HOST = "127.0.0.1";
const STOP_FILE = path.join(HERE, "stop.now");
const stopped = () => process.env.STOP === "1" || existsSync(STOP_FILE);
// The local stand-in for the Worker's COOKIE_KEY and Turnstile's test secret; the dummy token is what the test site key gives.
const COOKIE_KEY = "wasmdroid-local-cookie-key";
const DUMMY_TOKEN = "XXXX.DUMMY.TOKEN.XXXX";
const COOKIE_TTL = Number(process.env.COOKIE_MAX_AGE ?? 43200);
// Chrome treats http://127.0.0.1 as a secure context and accepts Secure cookies there, so the attributes are the Worker's.
const MARK = { "x-wasmdroid": "1" };
const DELAY_MS = Number(process.env.DELAY_MS ?? 0);
const READ_LOG = process.env.READ_LOG ?? "";

const b64u = (buf) => Buffer.from(buf).toString("base64url");
const sign = (payload) => createHmac("sha256", COOKIE_KEY).update(payload).digest();

const MIME = {
	".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8",
	".css": "text/css; charset=utf-8", ".json": "application/json", ".wasm": "application/wasm", ".svg": "image/svg+xml",
	".png": "image/png", ".ico": "image/x-icon", ".txt": "text/plain; charset=utf-8", ".webmanifest": "application/manifest+json",
	".map": "application/json", ".woff2": "font/woff2", ".md": "text/markdown; charset=utf-8",
};

function reply(res, status, body, type, extra = {}) {
	res.writeHead(status, { ...ISOLATION, ...MARK, "cache-control": "no-store", "content-type": type, ...extra });
	res.end(body);
}

const needsSession = (p) => p.startsWith("/files/") || (p.startsWith("/lineage/") && !p.endsWith(".json"));

/** A Node request's headers as fetch Headers (only single-valued ones). */
function headersOf(req) {
	const headers = new Headers();
	for (const [name, value] of Object.entries(req.headers)) if (typeof value === "string") headers.set(name, value);
	return headers;
}

/** The bucket's files: the image under its v1 name or one named by image id, and the sets under lineage/. */
export function localFileFor(image, sets) {
	return (key) => {
		if (/^distros\/android(-[0-9a-f]{16})?\.erofs$/.test(key)) return image;
		if (!key.startsWith("lineage/")) return null;
		const file = path.resolve(sets, key.slice("lineage/".length));
		return file.startsWith(sets + path.sep) ? file : null;
	};
}

// The meeting point. ROOMS only passes shareRefusal's check: each server's rooms (serveLocal) take the request.
const SHARE_LOG = process.env.SHARE_LOG ?? "";
const allow = { limit: async () => ({ success: true }) };
const shareEnv = { COOKIE_KEY, ROOMS: "serve-local", SHARE_MAKE: allow, SHARE_JOIN: allow, SHARE_BACK: allow };

function shareLog(id, side, what) {
	if (SHARE_LOG) appendFileSync(SHARE_LOG, `${new Date().toISOString()} ${id.slice(0, 8)} ${side} ${what}\n`);
}

/** A message's type for the log: its `t` when that is a plain word, else "?". */
const typeOf = (msg) => (typeof msg?.t === "string" && /^[a-z]{1,16}$/.test(msg.t) ? msg.t : "?");
const hexPairs = (n) => [...randomBytes(n)].map((b) => b.toString(16).padStart(2, "0").toUpperCase()).join(":");

/** The URL of a request on the host it was sent to (the Worker compares the Origin with it), else null. */
function urlOn(req, port) {
	try {
		return new URL(req.url, `http://${req.headers.host ?? `${HOST}:${port}`}`);
	} catch {
		return null;
	}
}

const shareRequest = (req, url) => new Request(url, { method: req.method, headers: headersOf(req) });

function makeRoom(rooms, id, { join, tamper = [] }) {
	const rec = { room: null, tamper: new Set(tamper), helloDone: false, conns: new Set() };
	rec.room = new Room({
		id,
		ice: [],
		now: () => Date.now(),
		setTimer: (fn, ms) => setTimeout(fn, ms),
		clearTimer: (h) => clearTimeout(h),
		// Kept a while after its end, as the Durable Object keeps it: a gone side's back=1 still gets its end.
		onEnd: () => {
			setTimeout(() => {
				if (rooms.get(id) === rec) rooms.delete(id);
			}, STALL_MS).unref();
		},
		joinMs: join,
	});
	return rec;
}

/** Send's message as /__share's tamper changes it (its first hello's fp; a second fingerprint in each offer), else null. */
function tamperedText(rec, msg) {
	if (rec.tamper.has("hello") && !rec.helloDone && msg.t === "hello") {
		rec.helloDone = true;
		return JSON.stringify({ ...msg, fp: hexPairs(32) });
	}
	if (rec.tamper.has("sdp") && msg.t === "sdp" && msg.kind === "offer" && typeof msg.sdp === "string") {
		const nl = msg.sdp.includes("\r\n") ? "\r\n" : "\n";
		const lines = msg.sdp.split(nl);
		const m = lines.findIndex((l) => l.startsWith("m="));
		if (m < 0) return null;
		lines.splice(m + 1, 0, `a=fingerprint:sha-512 ${hexPairs(64)}`);
		return JSON.stringify({ ...msg, sdp: lines.join(nl) });
	}
	return null;
}

function onShareMessage(rec, id, side, sock, buf) {
	let text = buf.toString("utf8"), msg = null;
	try {
		msg = JSON.parse(text);
	} catch {}
	if (side === "send" && rec.tamper.size && msg !== null && typeof msg === "object") text = tamperedText(rec, msg) ?? text;
	shareLog(id, side, typeOf(msg));
	rec.room.message(sock, text);
}

/** A refused upgrade ends at its HTTP status, as the Worker answers it. */
function refuseUpgrade(raw, status) {
	raw.once("finish", () => raw.destroy());
	raw.end(`HTTP/1.1 ${status} ${http.STATUS_CODES[status] ?? ""}\r\nconnection: close\r\ncontent-length: 0\r\n\r\n`);
}

/** A /share/ request without a WebSocket upgrade: the Worker's refusal (405 or 426). */
async function sharePlain(req, res, port) {
	const url = urlOn(req, port);
	const r = (url && (await shareRefusal(shareRequest(req, url), shareEnv))) ?? new Response("websocket only\n", { status: 426 });
	res.writeHead(r.status, Object.fromEntries(r.headers));
	res.end(req.method === "HEAD" ? undefined : await r.text());
}

/**
 * Starts the local server on 127.0.0.1:`port` (0: any free port) and resolves with the http.Server once it listens.
 *   site    the assembled site folder (static paths)
 *   sets    the snapshot sets folder (<resolution>/<look>/home.kwsnap.gz ...), for the default bucket
 *   image   the android.erofs image, for the default bucket
 *   bucket  the Worker's bucket instead of the default one over `sets` and `image`
 *   relayLog(text)  each relay stream's CONNECT or refusal
 */
export function serveLocal({ site, sets, image, port = 8497, bucket, relayLog } = {}) {
	const SITE = path.resolve(site);
	const env = { BUCKET: bucket ?? fileBucket(localFileFor(path.resolve(image), path.resolve(sets))), COOKIE_KEY };
	const log = [];
	const stats = { since: new Date().toISOString(), requests: 0, byPath: {} };
	let t0 = 0;
	let own = [];
	const rooms = new Map(); // room id -> { room, tamper, helloDone, conns: Set<{ side, raw }> }
	let nextRoom = {}; // /__share's join and tamper, for the next room a send opens

	async function openSession(req, res) {
		if (req.method !== "POST") return reply(res, 405, "POST only\n", "text/plain; charset=utf-8", { allow: "POST" });
		let raw = "";
		for await (const c of req) raw += c;
		let token;
		try {
			token = JSON.parse(raw)?.token;
		} catch {}
		if (token !== DUMMY_TOKEN) return reply(res, 403, '{"ok":false}', "application/json");
		const payload = b64u(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + COOKIE_TTL }));
		const cookie = `wd=${payload}.${b64u(sign(payload))}; Path=/; Max-Age=${COOKIE_TTL}; HttpOnly; Secure; SameSite=Strict`;
		reply(res, 200, '{"ok":true}', "application/json", { "set-cookie": cookie });
	}

	/** The headers `_headers` gives `pathname` (Cloudflare's format: path lines, indented `Name: value` lines). */
	function siteHeaders(pathname) {
		const out = {};
		let file;
		try {
			file = readFileSync(path.join(SITE, "_headers"), "utf8");
		} catch {
			return out;
		}
		let on = false;
		for (const line of file.split("\n")) {
			if (!line.trim() || line.trim().startsWith("#")) continue;
			if (!/^\s/.test(line)) {
				const re = new RegExp("^" + line.trim().replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*") + "$");
				on = re.test(pathname);
			} else if (on) {
				const i = line.indexOf(":");
				if (i > 0) out[line.slice(0, i).trim().toLowerCase()] = line.slice(i + 1).trim();
			}
		}
		return out;
	}

	function staticFile(pathname) {
		let rel;
		try {
			rel = decodeURIComponent(pathname);
		} catch {
			return null;
		}
		let file = path.resolve(SITE, "." + rel);
		if (file !== SITE && !file.startsWith(SITE + path.sep)) return null;
		try {
			if (statSync(file).isDirectory()) file = path.join(file, "index.html");
			const st = statSync(file);
			return st.isFile() ? { file, st } : null;
		} catch {
			return null;
		}
	}

	function sendStatic(req, res, pathname) {
		// The android page is also reachable at /android.html (the unkernel test tools use that path).
		if (pathname === "/android.html") pathname = "/";
		const hit = existsSync(SITE) ? staticFile(pathname) : null;
		const base = { ...siteHeaders(pathname) };
		if (!hit || (req.method !== "GET" && req.method !== "HEAD")) {
			const status = hit ? 405 : 404;
			res.writeHead(status, { ...base, "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" });
			return res.end(req.method === "HEAD" ? undefined : status === 404 ? "not found\n" : "GET or HEAD only\n");
		}
		const { file, st } = hit;
		res.writeHead(200, {
			"content-type": MIME[path.extname(file)] ?? "application/octet-stream",
			"content-length": st.size,
			"cache-control": "public, max-age=0, must-revalidate",
			etag: `"${st.size.toString(16)}-${Math.floor(st.mtimeMs).toString(16)}"`,
			...base,
		});
		if (req.method === "HEAD") return res.end();
		createReadStream(file).pipe(res);
	}

	async function sendWorker(req, res, url) {
		const arrived = Date.now();
		if (READ_LOG) {
			res.on("close", () => {
				const range = req.headers.range ?? "-";
				appendFileSync(READ_LOG, `${arrived - t0} ${req.method} ${url.pathname} ${range} ${res.bytesSent} ${res.statusCode} done+${Date.now() - arrived}ms\n`);
			});
		}
		if (DELAY_MS > 0) await new Promise((r) => setTimeout(r, DELAY_MS));
		stats.requests++;
		const k = `${req.method} ${url.pathname}`;
		stats.byPath[k] = (stats.byPath[k] ?? 0) + 1;
		// /lineage/**.json are static assets in production: the site's copy when it has one, and they keep serving while
		// the Worker is over its limit.
		const json = !needsSession(url.pathname) && url.pathname.startsWith("/lineage/") && url.pathname.endsWith(".json");
		if (json && (stopped() || staticFile(url.pathname))) return sendStatic(req, res, url.pathname);
		if (stopped()) {
			// Cloudflare's own page: no x-wasmdroid marker, and (like the real one) not the Worker's isolation headers.
			res.writeHead(429, { "content-type": "text/html; charset=utf-8" });
			return res.end(req.method === "HEAD" ? undefined : "<!doctype html><title>Error 1027</title><p>error code: 1027</p>\n");
		}
		if (url.pathname === "/session") return openSession(req, res);
		const r = await worker.fetch(new Request(url, { method: req.method, headers: headersOf(req) }), env);
		const out = Object.fromEntries(r.headers);
		// /lineage/**.json is a static asset in production: no Worker marker.
		if (!needsSession(url.pathname)) delete out["x-wasmdroid"];
		res.writeHead(r.status, out);
		if (!r.body || req.method === "HEAD") return res.end();
		const body = Readable.fromWeb(r.body);
		res.on("close", () => body.destroy());
		// A body that fails part way (a download that did not check out) ends the answer short.
		body.on("error", () => res.destroy());
		body.pipe(res);
	}

	/** A /share/ upgrade: the Worker's checks, then its room's connect with the query's side, back=1 and token. */
	async function shareUpgrade(req, raw, head) {
		raw.on("error", () => {});
		const url = urlOn(req, port);
		const status = url ? (await shareRefusal(shareRequest(req, url), shareEnv))?.status : 400;
		if (status) return refuseUpgrade(raw, status);
		const accept = await acceptWebSocket();
		if (raw.destroyed) return;
		const id = roomOf(url.pathname), q = url.searchParams, side = q.get("side"), back = q.get("back") === "1";
		let rec = rooms.get(id);
		const made = !rec;
		if (made) {
			const opens = side === "send" && !back;
			rec = makeRoom(rooms, id, opens ? nextRoom : {});
			if (opens) nextRoom = {};
			rooms.set(id, rec);
		}
		shareLog(id, side, back ? "back" : "connect");
		const conn = { side, raw };
		const sock = {
			closed: false,
			send: (text) => ws.send(Buffer.from(text, "utf8")),
			close: (code) => {
				sock.closed = true;
				ws.close(code);
			},
		};
		const ws = accept(req, raw, head, (buf) => onShareMessage(rec, id, side, sock, buf), () => {
			rec.conns.delete(conn);
			rec.room.closed(sock);
		});
		rec.conns.add(conn);
		rec.room.connect(side, sock, back, q.get("token") ?? "");
		// A get or back=1 on no room is refused at once and leaves the room new: it is not kept.
		if (made && sock.closed && rooms.get(id) === rec) rooms.delete(id);
	}

	/** /__share: join and tamper wait for the next room a send opens; close drops that side's live sockets now. */
	function shareControl(url, res) {
		const next = { ...nextRoom };
		const drop = [];
		for (const [k, v] of url.searchParams) {
			if (k === "join" && /^[1-9]\d{0,8}$/.test(v)) next.join = Number(v);
			else if (k === "tamper" && (v === "hello" || v === "sdp")) next.tamper = [...new Set([...(next.tamper ?? []), v])];
			else if (k === "close" && (v === "send" || v === "get")) drop.push(v);
			else return reply(res, 400, `/__share takes join=MS, tamper=hello|sdp, close=send|get (not ${k})\n`, "text/plain; charset=utf-8");
		}
		nextRoom = next;
		let dropped = 0;
		for (const side of drop) {
			for (const rec of rooms.values()) {
				for (const c of rec.conns) {
					// No close frame: the client sees its connection end, as on a network drop.
					if (c.side !== side || c.raw.destroyed || c.raw.writableEnded) continue;
					c.raw.destroy();
					dropped++;
				}
			}
		}
		reply(res, 200, JSON.stringify({ next: nextRoom, dropped }) + "\n", "application/json");
	}

	// Upgrades on /wisp/ and /share/ only; another path's is answered as a plain request (a Node without
	// shouldUpgradeCallback sends it to the upgrade handler, which refuses it).
	const upgrades = (req) => {
		const p = urlOn(req, port)?.pathname;
		return p === "/wisp/" || !!p?.startsWith("/share/");
	};
	const server = http.createServer({ shouldUpgradeCallback: upgrades }, async (req, res) => {
		res.bytesSent = 0;
		for (const m of ["write", "end"]) {
			const orig = res[m].bind(res);
			res[m] = (chunk, ...rest) => {
				if (chunk && typeof chunk !== "function") res.bytesSent += Buffer.byteLength(chunk);
				return orig(chunk, ...rest);
			};
		}
		try {
			const url = new URL(req.url, `http://${HOST}:${port}`);
			if (!url.pathname.startsWith("/__") && !url.pathname.startsWith("/share/")) {
				if (!t0) t0 = Date.now();
				const entry = { t: Date.now(), method: req.method, host: req.headers.host, url: req.url, range: req.headers.range ?? null, status: null };
				res.on("close", () => { entry.status = res.statusCode; });
				log.push(entry);
				if (log.length > 50000) log.shift();
			}
			if (url.pathname === "/__log") {
				res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
				return res.end(JSON.stringify(log) + "\n");
			}
			if (url.pathname === "/__share") return shareControl(url, res);
			if (url.pathname === "/__stats" || url.pathname === "/__reset") {
				res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
				res.end(JSON.stringify(stats, null, 1) + "\n");
				if (url.pathname === "/__reset") {
					stats.since = new Date().toISOString();
					stats.requests = 0;
					t0 = 0;
					stats.byPath = {};
					log.length = 0;
				}
				return;
			}
			if (url.pathname.startsWith("/share/")) return await sharePlain(req, res, port);
			if (url.pathname === "/session" || url.pathname.startsWith("/lineage/") || url.pathname.startsWith("/files/")) return await sendWorker(req, res, url);
			sendStatic(req, res, url.pathname);
		} catch (e) {
			console.error(e);
			if (!res.headersSent) res.writeHead(500, { "content-type": "text/plain" });
			res.end("internal error\n");
		}
	});

	server.on("upgrade", (req, socket, head) => {
		if (urlOn(req, port)?.pathname.startsWith("/share/")) {
			return shareUpgrade(req, socket, head).catch((e) => {
				console.error(`serve-local: a /share/ upgrade failed (${e?.name ?? "error"})`);
				socket.destroy();
			});
		}
		socket.on("error", () => socket.destroy());
		const refuse = (status, why) => {
			relayLog?.(`REFUSED a WebSocket to ${req.url}: ${why}`);
			socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
		};
		if (req.url !== "/wisp/") return refuse("404 Not Found", "not /wisp/");
		if (stopped()) return refuse("429 Too Many Requests", "stopped");
		// The page's own origin, on this server's own host name (no other page, no rebound name).
		if (!own.includes(req.headers.host ?? "")) return refuse("403 Forbidden", `host ${JSON.stringify(req.headers.host ?? null)}`);
		if (!own.some((h) => req.headers.origin === `http://${h}`)) return refuse("403 Forbidden", `origin ${JSON.stringify(req.headers.origin ?? null)}`);
		acceptWisp(req, socket, head, { log: relayLog });
	});

	return new Promise((resolve, reject) => {
		server.once("error", reject);
		server.listen(port, HOST, () => {
			server.off("error", reject);
			port = server.address().port;
			own = [`${HOST}:${port}`, `localhost:${port}`];
			resolve(server);
		});
	});
}

// Alone (local.sh): the settings from the environment.
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	// SITE_DIR: the assembled site; SET_DIR: the snapshot sets, laid out as <resolution>/<look>/home.kwsnap.gz etc. (the
	// keys under lineage/); IMAGE_FILE: the android.erofs image, default $WASMDROID_IMAGE_DIR/android.erofs;
	// RELAY_LOG: a file for the relay's CONNECT and REFUSED lines.
	const site = process.env.SITE_DIR ? path.resolve(process.env.SITE_DIR) : path.join(R, "site/dist");
	const sets = process.env.SET_DIR ? path.resolve(process.env.SET_DIR) : path.join(R, "set");
	const image = path.resolve(process.env.IMAGE_FILE ?? path.join(process.env.WASMDROID_IMAGE_DIR ?? path.join(R, "image"), "android.erofs"));
	const port = Number(process.env.PORT ?? 8497);
	const relayLog = process.env.RELAY_LOG ? (m) => appendFileSync(process.env.RELAY_LOG, `${new Date().toISOString()} ${m}\n`) : undefined;
	await serveLocal({ site, sets, image, port, relayLog });
	console.log(`serve-local on http://${HOST}:${port}${stopped() ? " (stopped)" : ""}${existsSync(site) ? "" : " (no site/dist yet: static paths 404)"}`);
}
