// SPDX-License-Identifier: MIT
// Copyright (C) 2026 Aditya Salunkhe
// A share's room: the Durable Object where two browsers swap signalling. send opens it, get joins (each gets a
// back=1 token and the ICE servers: Cloudflare's STUN, no relay), both say hello, send approves, then SDPs without addresses and ICE
// candidates pass; either side's rising progress keeps it alive until a progress `all` (every byte is in) stops that
// clock; done, refuse, cancel, a timeout or a bad message ends it, and a refuse or cancel queued for a gone side still
// reaches that side's back=1 for STALL_MS after the end.
// The room keeps nothing: no storage, no network address (an SDP with one is refused), no session.
// The in-memory Room lives while a timer is pending, and every live phase has one (auto-answered pings are not one). A
// deploy or a restart loses it: both pages then end gone. An id no longer in memory opens a new room, so a link works
// once by the receiving page's rule (it refuses a link it opened before), not the room's.
// Node runs Room; ShareRoom needs the Workers runtime.

export const JOIN_MS = 600000,
	SETUP_MS = 600000,
	STALL_MS = 60000,
	ROOM_MAX_MS = 10800000,
	MSG_MAX = 65536,
	QUEUE_MAX = 64,
	PING = '{"t":"ping"}',
	PONG = '{"t":"pong"}';

const enc = new TextEncoder();
const b64 = (bytes) => btoa(String.fromCharCode(...bytes));
const b64u = (bytes) => b64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const OTHER = { send: "get", get: "send" };
// Only these wait in a gone side's queue; anything else for it is dropped.
const CONTROL = new Set(["commit", "hello", "approved", "refuse", "cancel"]);
const CANCEL_WHYS = new Set(["no-path", "unverified", "stalled", "broken"]);

/** Both sides' ICE servers: Cloudflare's public STUN (it serves the site already, so no new party sees an address). */
export const ICE = Object.freeze([Object.freeze({ urls: Object.freeze(["stun:stun.cloudflare.com:3478"]) })]);

/** Null for an SDP without network addresses, else why not. */
export function sdpRefusal(sdp) {
	if (typeof sdp !== "string") return "the sdp is not text";
	for (const line of sdp.split(/\r\n|\r|\n/)) {
		if (line.startsWith("a=candidate")) return "the sdp has a candidate line";
		if (line.startsWith("c=") && line !== "c=IN IP4 0.0.0.0" && line !== "c=IN IP6 ::") return "the sdp has a network address";
	}
	return null;
}

const isText = (v, max = Infinity) => typeof v === "string" && v.length <= max;

function sameToken(given, token) {
	if (typeof given !== "string" || given.length !== token.length) return false;
	let diff = 0;
	for (let i = 0; i < token.length; i++) diff |= given.charCodeAt(i) ^ token.charCodeAt(i);
	return diff === 0;
}

// Socket calls never throw into the room: a dead socket reports its close by itself.
function say(sock, text) {
	try {
		sock.send(text);
	} catch {}
}
const put = (sock, msg) => say(sock, JSON.stringify(msg));
function shut(sock, code, reason) {
	try {
		sock.close(code, reason);
	} catch {}
}

/** One room's protocol over plain sockets and injected time, so Node can test it and serve-local can run it. */
export class Room {
	#ice;
	#now;
	#setTimer;
	#clearTimer;
	#onEnd;
	#joinMs;
	#phase = "new"; // new, open, joined, approved, ended
	#sides = { send: { token: null, sock: null, queue: [] }, get: { token: null, sock: null, queue: [] } };
	#timers = new Map();
	#hellos = new Set();
	#committed = false;
	#progressed = false;
	#tops = { send: null, get: null }; // each side's largest progress
	#tail = false; // a progress `all` came: no stall clock, a gone get ends the room after STALL_MS
	#late = null; // after the end: the refuse or cancel each gone side still gets on its back=1, until a time

	/** `ice`: ICE unless a local run passes its own (serve-local: none, so its pages stay offline). */
	constructor({ id, now, setTimer, clearTimer, onEnd, joinMs = JOIN_MS, ice = ICE }) {
		if (!/^[0-9a-f]{32}$/.test(id)) throw new TypeError("a room id is 32 lower-case hex digits");
		this.#ice = ice;
		this.#now = now;
		this.#setTimer = setTimer;
		this.#clearTimer = clearTimer;
		this.#onEnd = onEnd;
		this.#joinMs = joinMs;
	}

	get ended() {
		return this.#phase === "ended";
	}

	connect(side, sock, back = false, token = "") {
		if (this.ended) return this.#lateEnd(side, sock, back, token);
		if (side !== "send" && side !== "get") return shut(sock, 4400, "bad side");
		const s = this.#sides[side];
		if (back) {
			if (s.token === null) return shut(sock, 4404, "no room");
			if (!sameToken(token, s.token)) return shut(sock, 4409, "taken");
			return this.#rejoin(side, sock);
		}
		if (s.token !== null) return shut(sock, 4409, "taken");
		if (side === "send") return this.#open(sock);
		if (this.#phase !== "open") return shut(sock, 4404, "no room");
		const g = this.#sides.get;
		this.#phase = "joined";
		g.token = newToken();
		g.sock = sock;
		this.#deliver("send", { t: "joined", ice: this.#ice });
		put(sock, { t: "joined", ice: this.#ice, token: g.token });
	}

	message(sock, text) {
		this.#message(sock, text);
	}

	closed(sock) {
		this.#closed(sock);
	}

	#open(sock) {
		const s = this.#sides.send;
		this.#phase = "open";
		s.token = newToken();
		s.sock = sock;
		this.#arm("join", this.#joinMs, () => this.#end("expired"));
		this.#arm("max", ROOM_MAX_MS, () => this.#end("too-long"));
		put(sock, { t: "open", token: s.token });
	}

	#rejoin(side, sock) {
		const s = this.#sides[side];
		// A socket the room still thinks open (the edge has not seen it end) is replaced.
		if (s.sock) shut(s.sock, 4000, "replaced");
		this.#disarm(`gone-${side}`);
		s.sock = sock;
		put(sock, this.#phase === "open" ? { t: "rejoined" } : { t: "rejoined", ice: this.#ice });
		this.#deliver(OTHER[side], { t: "back" });
		for (const msg of s.queue.splice(0)) put(sock, msg);
	}

	/** After the end: a gone side's back=1 with its token, within STALL_MS, gets what was queued for it, then the end. */
	#lateEnd(side, sock, back, token) {
		const late = this.#late;
		const mine = back && (side === "send" || side === "get") ? late?.sides[side] : undefined;
		if (!mine || this.#now() >= late.until || !sameToken(token, mine.token)) return shut(sock, 4404, "no room");
		delete late.sides[side];
		for (const msg of mine.msgs) put(sock, msg);
		put(sock, { t: "end", why: late.why });
		shut(sock, 1000, late.why);
	}

	#sideOf(sock) {
		if (sock == null) return null;
		if (this.#sides.send.sock === sock) return "send";
		if (this.#sides.get.sock === sock) return "get";
		return null;
	}

	#closed(sock) {
		const side = this.#sideOf(sock);
		if (!side) return;
		this.#sides[side].sock = null;
		this.#deliver(OTHER[side], { t: "gone" });
		// After the first progress a gone side ends nothing (the stall timer decides), but for get once every byte is in.
		if (!this.#progressed || (this.#tail && side === "get")) this.#arm(`gone-${side}`, STALL_MS, () => this.#end(this.#phase === "approved" ? "stalled" : "cancelled"));
	}

	#message(sock, text) {
		const side = this.#sideOf(sock);
		if (!side) return;
		if (typeof text !== "string" || text.length > MSG_MAX || enc.encode(text).length > MSG_MAX) return this.#end("broken");
		let msg;
		try {
			msg = JSON.parse(text);
		} catch {
			return this.#end("broken");
		}
		if (msg === null || typeof msg !== "object" || Array.isArray(msg)) return this.#end("broken");
		if (msg.t === "ping") return say(sock, PONG);
		if (!this.#handle(side, msg)) this.#end("broken");
	}

	/** Acts on one client message; false when it is unknown, from the wrong side, out of its phase or malformed. */
	#handle(side, msg) {
		const other = OTHER[side];
		const phase = this.#phase;
		switch (msg.t) {
			case "commit":
				if (side !== "get" || phase !== "joined" || this.#committed || !isText(msg.c, 128)) return false;
				this.#committed = true;
				this.#deliver(other, { t: "commit", c: msg.c });
				return true;
			case "hello":
				if (phase !== "joined" || this.#hellos.has(side) || !isText(msg.fp) || !isText(msg.mac)) return false;
				this.#hellos.add(side);
				this.#deliver(other, { t: "hello", fp: msg.fp, mac: msg.mac });
				return true;
			case "sdp":
				if (phase !== "joined" && phase !== "approved") return false;
				if (msg.kind !== (side === "send" ? "offer" : "answer") || sdpRefusal(msg.sdp) !== null || !isText(msg.mac, 64)) return false;
				this.#deliver(other, { t: "sdp", kind: msg.kind, sdp: msg.sdp, mac: msg.mac });
				return true;
			case "approve":
				if (side !== "send" || phase !== "joined" || this.#hellos.size !== 2) return false;
				this.#phase = "approved";
				this.#disarm("join");
				this.#arm("setup", SETUP_MS, () => this.#end("stalled"));
				this.#deliver("get", { t: "approved" });
				return true;
			case "cand":
				if (phase !== "approved") return false;
				this.#deliver(other, { t: "cand", c: msg.c });
				return true;
			case "progress": {
				if (phase !== "approved" || !Number.isFinite(msg.n) || (msg.all !== undefined && msg.all !== true)) return false;
				if (!this.#progressed) {
					this.#progressed = true;
					this.#disarm("setup");
					this.#disarm("gone-send");
					this.#disarm("gone-get");
				}
				if (msg.all === true && !this.#tail) {
					// Every byte is in: the write and the commit run without a clock while get stays.
					this.#tail = true;
					this.#disarm("stall");
					if (!this.#sides.get.sock) this.#arm("gone-get", STALL_MS, () => this.#end("stalled"));
				}
				const top = this.#tops[side];
				if (this.#tail || (top !== null && msg.n <= top)) return true;
				// A top per side: the stall wait starts again when either side's rises.
				this.#tops[side] = msg.n;
				this.#arm("stall", STALL_MS, () => this.#end("stalled"));
				return true;
			}
			case "done":
				if (side !== "get" || phase !== "approved") return false;
				this.#deliver(other, { t: "done" });
				this.#end("done");
				return true;
			case "refuse":
				if (side !== "get" || !isText(msg.why)) return false;
				this.#deliver(other, { t: "refuse", why: msg.why.slice(0, 300) });
				this.#end("refused");
				return true;
			case "cancel": {
				const why = CANCEL_WHYS.has(msg.why) ? msg.why : null;
				this.#deliver(other, why ? { t: "cancel", why } : { t: "cancel" });
				this.#end(why ?? "cancelled");
				return true;
			}
			default:
				return false;
		}
	}

	/** Sends to a connected side; for a gone one queues control messages and drops the rest. */
	#deliver(side, msg) {
		const s = this.#sides[side];
		if (s.sock) return put(s.sock, msg);
		if (s.token === null || !CONTROL.has(msg.t)) return;
		s.queue.push(msg);
		if (s.queue.length > QUEUE_MAX) this.#end("broken");
	}

	#arm(name, ms, fn) {
		if (this.ended) return;
		this.#disarm(name);
		const fire = () => {
			// A timer disarmed or re-armed meanwhile does nothing.
			if (this.#timers.get(name) !== h) return;
			this.#timers.delete(name);
			fn();
		};
		const h = this.#setTimer(fire, ms);
		this.#timers.set(name, h);
	}

	#disarm(name) {
		if (!this.#timers.has(name)) return;
		this.#clearTimer(this.#timers.get(name));
		this.#timers.delete(name);
	}

	#end(why) {
		if (this.ended) return;
		this.#phase = "ended";
		for (const h of this.#timers.values()) this.#clearTimer(h);
		this.#timers.clear();
		const sides = {};
		for (const [side, s] of Object.entries(this.#sides)) {
			const ends = s.sock || s.token === null ? [] : s.queue.filter((m) => m.t === "refuse" || m.t === "cancel");
			if (ends.length) sides[side] = { token: s.token, msgs: ends };
			s.queue.length = 0;
			if (!s.sock) continue;
			put(s.sock, { t: "end", why });
			shut(s.sock, 1000, why);
			s.sock = null;
		}
		if (Object.keys(sides).length) {
			this.#late = { sides, why, until: this.#now() + STALL_MS };
			// A pending timer keeps the object in memory for that side's return.
			this.#setTimer(() => (this.#late = null), STALL_MS);
		}
		this.#onEnd();
	}
}

function newToken() {
	return b64u(crypto.getRandomValues(new Uint8Array(16)));
}

/** What the room holds for one connecting socket: its frames and close wait until fetch knows the runtime socket. */
class Sock {
	#ws = null;
	#early = [];
	closed = null;

	send(text) {
		if (this.#ws) this.#ws.send(text);
		else this.#early.push(text);
	}

	close(code, reason) {
		if (this.#ws) this.#ws.close(code, reason);
		else this.closed ??= [code, reason];
	}

	bind(ws) {
		this.#ws = ws;
		for (const text of this.#early.splice(0)) say(ws, text);
		if (this.closed) shut(ws, ...this.closed);
	}
}

/** The Durable Object: one Room per instance, made at its first fetch; nothing is written to storage. */
export class ShareRoom {
	#ctx;
	#room = null;
	#socks = new Map(); // runtime socket -> the Sock the room holds

	constructor(ctx) {
		this.#ctx = ctx;
		ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair(PING, PONG));
	}

	async fetch(request) {
		const url = new URL(request.url);
		const id = /^\/share\/([0-9a-f]{32})$/.exec(url.pathname)?.[1];
		if (!id) return new Response("not found\n", { status: 404 });
		if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") return new Response("websocket only\n", { status: 426 });
		this.#room ??= new Room({
			id,
			now: () => Date.now(),
			setTimer: (fn, ms) => setTimeout(fn, ms),
			clearTimer: (h) => clearTimeout(h),
			onEnd: () => {},
		});
		const query = url.searchParams;
		const sock = new Sock();
		this.#room.connect(query.get("side") ?? "", sock, query.get("back") === "1", query.get("token") ?? "");
		const [client, server] = Object.values(new WebSocketPair());
		// A refused connect ends on a plain socket: a hibernatable one that never got a frame keeps its connection
		// open after the close until the object is evicted. A kept one is accepted for hibernation.
		if (sock.closed) server.accept();
		else {
			this.#ctx.acceptWebSocket(server);
			this.#socks.set(server, sock);
		}
		sock.bind(server);
		return new Response(null, { status: 101, webSocket: client });
	}

	webSocketMessage(ws, message) {
		const sock = this.#socks.get(ws);
		if (this.#room && sock) return this.#room.message(sock, message);
		// An instance that lost its room (evicted) treats every socket as after the end.
		shut(ws, 4404, "no room");
	}

	webSocketClose(ws) {
		this.#gone(ws);
		// Completes the close handshake where the runtime does not reply by itself.
		shut(ws, 1000, "");
	}

	webSocketError(ws) {
		this.#gone(ws);
	}

	#gone(ws) {
		const sock = this.#socks.get(ws);
		this.#socks.delete(ws);
		if (sock) this.#room?.closed(sock);
	}
}
