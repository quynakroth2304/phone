// SPDX-License-Identifier: MIT
// Copyright (C) 2026 Aditya Salunkhe
// Tests for the share room: a fake clock and fake sockets drive Room through the whole protocol.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
	Room,
	ICE,
	sdpRefusal,
	JOIN_MS,
	SETUP_MS,
	STALL_MS,
	ROOM_MAX_MS,
	MSG_MAX,
	QUEUE_MAX,
	PING,
	PONG,
} from "./share-room.mjs";

const T0 = 1800000000000;
const id = "ab".repeat(16);
const TOKEN = /^[A-Za-z0-9_-]{22}$/;
const OFFER = [
	"v=0",
	"o=- 4611731400430051336 2 IN IP4 127.0.0.1",
	"s=-",
	"t=0 0",
	"a=group:BUNDLE 0",
	"m=application 9 UDP/DTLS/SCTP webrtc-datachannel",
	"c=IN IP4 0.0.0.0",
	"a=ice-ufrag:abcd",
	"a=ice-pwd:abcdefghijklmnopqrstuvwx",
	"a=fingerprint:sha-256 AB:CD:EF",
	"a=setup:actpass",
	"a=mid:0",
	"a=sctp-port:5000",
	"a=max-message-size:262144",
	"",
].join("\r\n");

/** Timers run by advance(ms) in due order (ties in the order they were set); live() counts the pending ones. */
function fakeClock() {
	let now = T0;
	let seq = 0;
	const timers = new Map();
	return {
		now: () => now,
		setTimer: (fn, ms) => {
			timers.set(++seq, { at: now + ms, fn });
			return seq;
		},
		clearTimer: (h) => timers.delete(h),
		advance(ms) {
			const end = now + ms;
			for (;;) {
				let next = null;
				for (const [h, t] of timers) if (t.at <= end && (!next || t.at < next[1].at)) next = [h, t];
				if (!next) break;
				timers.delete(next[0]);
				now = next[1].at;
				next[1].fn();
			}
			now = end;
		},
		live: () => timers.size,
	};
}

function fakeSock() {
	return {
		got: [],
		raw: [],
		closes: [],
		send(text) {
			this.raw.push(text);
			this.got.push(JSON.parse(text));
		},
		close(code) {
			this.closes.push(code);
		},
	};
}
const ts = (sock) => sock.got.map((m) => m.t);
const last = (sock) => sock.got.at(-1);

function makeRoom(extra = {}) {
	const clock = fakeClock();
	let ends = 0;
	const room = new Room({ id, now: clock.now, setTimer: clock.setTimer, clearTimer: clock.clearTimer, onEnd: () => ends++, ...extra });
	return {
		room,
		clock,
		ends: () => ends,
		say: (sock, m) => room.message(sock, typeof m === "string" ? m : JSON.stringify(m)),
		/** One turn of the event loop. */
		settle: () => new Promise((r) => setImmediate(r)),
	};
}

async function joined(extra) {
	const r = makeRoom(extra);
	const send = fakeSock();
	const get = fakeSock();
	await r.room.connect("send", send);
	await r.room.connect("get", get);
	return { ...r, send, get, sendToken: send.got[0].token, getToken: get.got[0].token };
}

function hellos(r, send = r.send, get = r.get) {
	r.say(get, { t: "commit", c: "c".repeat(43) });
	r.say(send, { t: "hello", fp: "send-fp", mac: "send-mac" });
	r.say(get, { t: "hello", fp: "get-fp", mac: "get-mac" });
}

async function approved(extra) {
	const r = await joined(extra);
	hellos(r);
	r.say(r.send, { t: "approve" });
	return r;
}

function assertEnded(r, why, socks = [r.send, r.get], label = why) {
	assert.equal(r.room.ended, true, label);
	assert.equal(r.ends(), 1, label);
	assert.equal(r.clock.live(), 0, label);
	for (const sock of socks) {
		assert.deepEqual(last(sock), { t: "end", why }, label);
		assert.deepEqual(sock.closes, [1000], label);
	}
}

test("ICE: Cloudflare's STUN alone, no username or credential, frozen", () => {
	assert.deepEqual(ICE, [{ urls: ["stun:stun.cloudflare.com:3478"] }]);
	for (const server of ICE) assert.deepEqual(Object.keys(server), ["urls"]);
	assert.equal(/turns?:|username|credential/.test(JSON.stringify(ICE)), false);
	assert.ok(Object.isFrozen(ICE) && Object.isFrozen(ICE[0]) && Object.isFrozen(ICE[0].urls));
	// A local room (serve-local) may hand out its own list instead, e.g. none, to stay offline.
	const r = makeRoom({ ice: [] });
	const send = fakeSock(), get = fakeSock();
	r.room.connect("send", send);
	r.room.connect("get", get);
	assert.deepEqual([send.got[1], get.got[0].ice], [{ t: "joined", ice: [] }, []]);
});

test("sdpRefusal", () => {
	assert.equal(typeof sdpRefusal(OFFER.replace("a=mid:0", "a=candidate:1 1 udp 2122260223 192.0.2.7 50000 typ host")), "string");
	assert.equal(typeof sdpRefusal(OFFER.replace("c=IN IP4 0.0.0.0", "c=IN IP4 203.0.113.5")), "string");
	assert.equal(sdpRefusal(OFFER), null);
	assert.equal(sdpRefusal(OFFER.replace("c=IN IP4 0.0.0.0", "c=IN IP6 ::")), null);
	assert.equal(typeof sdpRefusal(OFFER.replace("a=mid:0\r\n", "a=mid:0\rc=IN IP4 203.0.113.5\r\n")), "string");
	assert.equal(typeof sdpRefusal(42), "string");
});

test("open and join", async () => {
	const r = makeRoom();
	const send = fakeSock();
	await r.room.connect("send", send);
	assert.deepEqual(ts(send), ["open"]);
	assert.deepEqual(Object.keys(send.got[0]).sort(), ["t", "token"]);
	assert.match(send.got[0].token, TOKEN);

	const get = fakeSock();
	await r.room.connect("get", get);
	assert.deepEqual(send.got[1], { t: "joined", ice: ICE });
	assert.deepEqual(ts(get), ["joined"]);
	assert.deepEqual(Object.keys(get.got[0]).sort(), ["ice", "t", "token"]);
	assert.deepEqual(get.got[0].ice, ICE);
	assert.match(get.got[0].token, TOKEN);
	assert.notEqual(get.got[0].token, send.got[0].token);

	for (const side of ["get", "send"]) {
		const again = fakeSock();
		await r.room.connect(side, again);
		assert.deepEqual(again.closes, [4409], side);
		assert.deepEqual(again.got, [], side);
	}
	const bad = fakeSock();
	await r.room.connect("watch", bad);
	assert.deepEqual(bad.closes, [4400]);
	assert.deepEqual(bad.got, []);
	assert.equal(send.got.length, 2);
	assert.equal(get.got.length, 1);
	assert.equal(r.room.ended, false);

	const lone = makeRoom();
	const early = fakeSock();
	await lone.room.connect("get", early);
	assert.deepEqual(early.closes, [4404]);
	assert.deepEqual(early.got, []);
});

test("connects wait for the one before them: a second get at once is 4409, a close during a join lands after it", async () => {
	const r = makeRoom();
	const send = fakeSock();
	await r.room.connect("send", send);
	const g1 = fakeSock();
	const g2 = fakeSock();
	const joining = [r.room.connect("get", g1), r.room.connect("get", g2)];
	r.room.closed(send);
	await Promise.all(joining);
	assert.deepEqual(ts(send), ["open", "joined"]);
	assert.deepEqual(ts(g1), ["joined", "gone"]);
	assert.deepEqual(g2.closes, [4409]);
	assert.deepEqual(g2.got, []);

	const j = await joined();
	j.room.closed(j.get);
	j.clock.advance(STALL_MS - 100);
	const get2 = fakeSock();
	const back = j.room.connect("get", get2, true, j.getToken);
	j.clock.advance(100);
	await back;
	assert.equal(j.room.ended, false);
	assert.equal(get2.got[0].t, "rejoined");
	assert.deepEqual(last(j.send), { t: "back" });
});

test("phases", async () => {
	const overhead = JSON.stringify({ t: "hello", fp: "", mac: "m" }).length;
	const hello = (bytes) => JSON.stringify({ t: "hello", fp: "x".repeat(bytes - overhead), mac: "m" });
	const broken = [
		["an approve before get's hello", (r) => (r.say(r.send, { t: "hello", fp: "f", mac: "m" }), r.say(r.send, { t: "approve" }))],
		["an approve from get", (r) => (hellos(r), r.say(r.get, { t: "approve" }))],
		["a cand before approval", (r) => r.say(r.send, { t: "cand", c: "candidate:1" })],
		["a progress before approval", (r) => r.say(r.get, { t: "progress", n: 1 })],
		["a progress from send before approval", (r) => r.say(r.send, { t: "progress", n: 1 })],
		["a done before approval", (r) => r.say(r.get, { t: "done" })],
		["a second hello", (r) => (hellos(r), r.say(r.get, { t: "hello", fp: "f", mac: "m" }))],
		["a commit from send", (r) => r.say(r.send, { t: "commit", c: "c" })],
		["a commit over 128 characters", (r) => r.say(r.get, { t: "commit", c: "c".repeat(129) })],
		["an answer from send", (r) => r.say(r.send, { t: "sdp", kind: "answer", sdp: OFFER, mac: "m" })],
		["an sdp mac over 64 characters", (r) => r.say(r.send, { t: "sdp", kind: "offer", sdp: OFFER, mac: "m".repeat(65) })],
		["an sdp with an address", (r) => r.say(r.send, { t: "sdp", kind: "offer", sdp: OFFER.replace("c=IN IP4 0.0.0.0", "c=IN IP4 203.0.113.5"), mac: "m" })],
		["an sdp with a candidate", (r) => r.say(r.get, { t: "sdp", kind: "answer", sdp: OFFER + "a=candidate:1 1 udp 1 192.0.2.7 9 typ host\r\n", mac: "m" })],
		["a message over 65536 bytes", (r) => r.say(r.get, hello(MSG_MAX + 1))],
		["65536 characters of two-byte text", (r) => r.say(r.get, JSON.stringify({ t: "hello", fp: "é".repeat(32768), mac: "m" }))],
		["not JSON", (r) => r.say(r.send, "{nope")],
		["JSON that is not an object", (r) => r.say(r.send, "[1]")],
		["an unknown t", (r) => r.say(r.send, { t: "x" })],
	];
	for (const [name, act] of broken) {
		const r = await joined();
		act(r);
		assertEnded(r, "broken", [r.send, r.get], name);
	}

	const r = await joined();
	r.say(r.get, hello(MSG_MAX));
	assert.equal(last(r.send).t, "hello");
	assert.equal(r.room.ended, false);

	const s = await joined();
	hellos(s);
	assert.deepEqual(s.send.got.slice(2), [
		{ t: "commit", c: "c".repeat(43) },
		{ t: "hello", fp: "get-fp", mac: "get-mac" },
	]);
	assert.deepEqual(s.get.got.slice(1), [{ t: "hello", fp: "send-fp", mac: "send-mac" }]);
	s.say(s.send, { t: "sdp", kind: "offer", sdp: OFFER, mac: "offer-mac" });
	assert.deepEqual(last(s.get), { t: "sdp", kind: "offer", sdp: OFFER, mac: "offer-mac" });
	s.say(s.get, { t: "sdp", kind: "answer", sdp: OFFER, mac: "answer-mac" });
	assert.deepEqual(last(s.send), { t: "sdp", kind: "answer", sdp: OFFER, mac: "answer-mac" });

	const sent = s.send.got.length;
	s.say(s.send, { t: "approve" });
	assert.deepEqual(last(s.get), { t: "approved" });
	assert.equal(s.send.got.length, sent);
	s.say(s.send, { t: "cand", c: "candidate:1 send" });
	assert.deepEqual(last(s.get), { t: "cand", c: "candidate:1 send" });
	s.say(s.get, { t: "cand", c: "candidate:1 get" });
	assert.deepEqual(last(s.send), { t: "cand", c: "candidate:1 get" });
	s.say(s.send, { t: "sdp", kind: "offer", sdp: OFFER, mac: "again" });
	assert.deepEqual(last(s.get), { t: "sdp", kind: "offer", sdp: OFFER, mac: "again" });

	const before = [s.send.got.length, s.get.got.length];
	s.say(s.get, { t: "progress", n: 1 });
	assert.deepEqual([s.send.got.length, s.get.got.length], before);

	s.clock.advance(STALL_MS - 1000);
	const live = s.clock.live();
	s.room.message(s.get, PING);
	assert.equal(s.get.raw.at(-1), PONG);
	assert.deepEqual([s.send.got.length, s.get.got.length], [before[0], before[1] + 1]);
	assert.equal(s.clock.live(), live);
	s.clock.advance(1000);
	assertEnded(s, "stalled");
});

test("timers", async () => {
	let r = await joined();
	hellos(r);
	r.clock.advance(JOIN_MS - 1);
	assert.equal(r.room.ended, false);
	r.clock.advance(1);
	assertEnded(r, "expired");
	const late = fakeSock();
	await r.room.connect("get", late);
	assert.deepEqual(late.closes, [4404]);
	assert.deepEqual(late.got, []);

	r = await approved();
	r.clock.advance(SETUP_MS - 1);
	assert.equal(r.room.ended, false);
	r.clock.advance(1);
	assertEnded(r, "stalled");

	r = await approved();
	r.clock.advance(590000);
	r.say(r.get, { t: "progress", n: 0 });
	r.clock.advance(59000);
	assert.equal(r.room.ended, false);
	r.clock.advance(1000);
	assertEnded(r, "stalled");

	r = await approved();
	r.say(r.get, { t: "progress", n: 5 });
	r.clock.advance(30000);
	r.say(r.get, { t: "progress", n: 5 });
	r.clock.advance(30000);
	assertEnded(r, "stalled", undefined, "an equal progress");

	r = await approved();
	r.say(r.get, { t: "progress", n: 5 });
	r.clock.advance(30000);
	r.say(r.get, { t: "progress", n: 6 });
	r.clock.advance(STALL_MS - 1);
	assert.equal(r.room.ended, false);
	r.clock.advance(1);
	assertEnded(r, "stalled", undefined, "a larger progress");

	r = await approved();
	for (let n = 1; n < ROOM_MAX_MS / 50000; n++) {
		r.clock.advance(50000);
		r.say(r.get, { t: "progress", n });
	}
	r.clock.advance(49999);
	assert.equal(r.room.ended, false);
	r.clock.advance(1);
	await r.settle();
	assertEnded(r, "too-long");

	r = await approved();
	let n = 0;
	const keepGoing = async (steps) => {
		for (let i = 0; i < steps; i++) {
			r.clock.advance(50000);
			r.say(r.get, { t: "progress", n: ++n });
		}
		await r.settle();
	};
	// 20 minutes of a moving share: nothing is renewed, so the room sends neither side anything.
	const seen = [r.send.got.length, r.get.got.length];
	await keepGoing(24);
	assert.deepEqual([ts(r.send).slice(seen[0]), ts(r.get).slice(seen[1])], [[], []]);

	const short = makeRoom({ joinMs: 20000 });
	const send = fakeSock();
	await short.room.connect("send", send);
	short.clock.advance(19999);
	assert.equal(short.room.ended, false);
	short.clock.advance(1);
	assertEnded({ ...short, send }, "expired", [send]);
});

test("gone and back", async () => {
	let r = makeRoom();
	const send = fakeSock();
	await r.room.connect("send", send);
	r.room.closed(send);
	r.clock.advance(STALL_MS - 1);
	const send2 = fakeSock();
	await r.room.connect("send", send2, true, send.got[0].token);
	assert.deepEqual(send2.got, [{ t: "rejoined" }]);
	r.clock.advance(1);
	assert.equal(r.room.ended, false);

	r = await joined();
	r.say(r.get, { t: "commit", c: "c" });
	r.say(r.get, { t: "hello", fp: "get-fp", mac: "m" });
	r.room.closed(r.get);
	assert.deepEqual(last(r.send), { t: "gone" });
	r.say(r.send, { t: "hello", fp: "send-fp", mac: "m" });
	r.say(r.send, { t: "sdp", kind: "offer", sdp: OFFER, mac: "m" });
	r.say(r.send, { t: "approve" });
	r.say(r.send, { t: "cand", c: "candidate:1" });
	r.clock.advance(30000);
	const get2 = fakeSock();
	await r.room.connect("get", get2, true, r.getToken);
	assert.deepEqual(get2.got, [
		{ t: "rejoined", ice: ICE },
		{ t: "hello", fp: "send-fp", mac: "m" },
		{ t: "approved" },
	]);
	assert.deepEqual(last(r.send), { t: "back" });
	r.say(get2, { t: "cand", c: "candidate:2" });
	assert.deepEqual(last(r.send), { t: "cand", c: "candidate:2" });

	r = await joined();
	r.room.closed(r.get);
	r.clock.advance(STALL_MS - 1);
	assert.equal(r.room.ended, false);
	r.clock.advance(1);
	assertEnded(r, "cancelled", [r.send]);
	assert.deepEqual(ts(r.get), ["joined"]);

	r = await approved();
	r.room.closed(r.send);
	assert.deepEqual(last(r.get), { t: "gone" });
	r.clock.advance(STALL_MS);
	assertEnded(r, "stalled", [r.get]);

	r = await approved();
	r.say(r.get, { t: "progress", n: 1 });
	r.room.closed(r.send);
	for (let n = 2; n <= 13; n++) {
		r.clock.advance(10000);
		r.say(r.get, { t: "progress", n });
	}
	assert.equal(r.room.ended, false);
	const send3 = fakeSock();
	await r.room.connect("send", send3, true, r.sendToken);
	assert.deepEqual(send3.got, [{ t: "rejoined", ice: ICE }]);
	assert.deepEqual(last(r.get), { t: "back" });
	r.clock.advance(STALL_MS);
	assertEnded(r, "stalled", [send3, r.get]);

	r = makeRoom();
	const opener = fakeSock();
	await r.room.connect("send", opener);
	const stranger = fakeSock();
	await r.room.connect("get", stranger, true, opener.got[0].token);
	assert.deepEqual(stranger.closes, [4404]);
	assert.deepEqual(stranger.got, []);
	assert.deepEqual(ts(opener), ["open"]);
});

test("back=1 needs the side's own token", async () => {
	const r = await joined();
	r.room.closed(r.get);
	const seen = r.send.got.length;
	const live = r.clock.live();
	for (const token of [r.sendToken, "A".repeat(22), ""]) {
		const s = fakeSock();
		await r.room.connect("get", s, true, token);
		assert.deepEqual(s.closes, [4409]);
		assert.deepEqual(s.got, []);
	}
	assert.equal(r.send.got.length, seen);
	assert.equal(r.clock.live(), live);
	assert.equal(r.room.ended, false);

	const get2 = fakeSock();
	await r.room.connect("get", get2, true, r.getToken);
	assert.equal(get2.got[0].t, "rejoined");

	const send2 = fakeSock();
	await r.room.connect("send", send2, true, r.sendToken);
	assert.deepEqual(r.send.closes, [4000]);
	assert.deepEqual(ts(send2), ["rejoined"]);
	assert.deepEqual(last(get2), { t: "back" });
	const heard = get2.got.length;
	r.room.closed(r.send);
	r.say(r.send, { t: "approve" });
	assert.equal(get2.got.length, heard);
	assert.equal(r.room.ended, false);

	hellos(r, send2, get2);
	r.say(send2, { t: "approve" });
	assert.deepEqual(last(get2), { t: "approved" });

	for (const sock of [r.send, r.get, send2, get2]) {
		for (const raw of sock.raw) {
			const m = JSON.parse(raw);
			if (raw.includes(r.sendToken)) assert.ok(sock === r.send && m.t === "open", raw);
			if (raw.includes(r.getToken)) assert.ok(sock === r.get && m.t === "joined", raw);
		}
	}
});

test("a side away 59 s while the other re-offers every 2 s: no `sdp`/`cand` queued, never broken; at 60 s stalled", async () => {
	assert.ok(29 * 4 > QUEUE_MAX);
	for (const comesBack of [true, false]) {
		const r = await approved();
		r.room.closed(r.get);
		for (let i = 1; i <= 29; i++) {
			r.clock.advance(2000);
			r.say(r.send, { t: "sdp", kind: "offer", sdp: OFFER, mac: "m" });
			for (let c = 0; c < 3; c++) r.say(r.send, { t: "cand", c: `candidate:${i}-${c}` });
		}
		r.clock.advance(1000);
		assert.equal(r.room.ended, false);
		if (comesBack) {
			const get2 = fakeSock();
			await r.room.connect("get", get2, true, r.getToken);
			assert.deepEqual(ts(get2), ["rejoined"]);
			assert.equal(r.room.ended, false);
			continue;
		}
		r.clock.advance(1000);
		assertEnded(r, "stalled", [r.send]);
	}
});

test("ends", async () => {
	let r = await approved();
	r.say(r.get, { t: "progress", n: 1 });
	r.say(r.get, { t: "done" });
	assert.deepEqual(r.send.got.at(-2), { t: "done" });
	assertEnded(r, "done");

	r = await joined();
	r.say(r.send, { t: "cancel" });
	assert.deepEqual(r.get.got.at(-2), { t: "cancel" });
	assertEnded(r, "cancelled");

	for (const why of ["no-path", "unverified", "stalled", "broken"]) {
		r = await approved();
		r.say(r.get, { t: "cancel", why });
		assert.deepEqual(r.send.got.at(-2), { t: "cancel", why });
		assertEnded(r, why);
	}
	r = await approved();
	r.say(r.send, { t: "cancel", why: "something else" });
	assert.deepEqual(r.get.got.at(-2), { t: "cancel" });
	assertEnded(r, "cancelled");

	r = await approved();
	r.say(r.get, { t: "refuse", why: "x".repeat(400) });
	assert.deepEqual(r.send.got.at(-2), { t: "refuse", why: "x".repeat(300) });
	assertEnded(r, "refused");

	const lone = makeRoom();
	const send = fakeSock();
	await lone.room.connect("send", send);
	lone.say(send, { t: "cancel" });
	assertEnded({ ...lone, send }, "cancelled", [send]);

	const seen = [r.send.got.length, r.get.got.length];
	r.say(r.send, { t: "hello", fp: "f", mac: "m" });
	r.room.closed(r.get);
	r.clock.advance(ROOM_MAX_MS);
	for (const [side, back, token] of [["send", false, ""], ["get", true, r.getToken]]) {
		const s = fakeSock();
		await r.room.connect(side, s, back, token);
		assert.deepEqual(s.closes, [4404]);
	}
	assert.deepEqual([r.send.got.length, r.get.got.length], seen);
	assertEnded(r, "refused");
});

test("progress from either side, a top per side: get silent 75 s while send's rises stays open; both silent 60 s is stalled", async () => {
	const r = await approved();
	r.say(r.get, { t: "progress", n: 0 });
	for (let i = 1; i <= 5; i++) {
		r.clock.advance(15000);
		r.say(r.send, { t: "progress", n: i << 20 });
	}
	assert.equal(r.room.ended, false, "75 s without get's progress");
	// get's own top: a rise below send's count still counts.
	r.say(r.get, { t: "progress", n: 1 });
	r.clock.advance(30000);
	r.say(r.send, { t: "progress", n: 5 << 20 });
	r.clock.advance(STALL_MS - 30000 - 1);
	assert.equal(r.room.ended, false);
	r.clock.advance(1);
	assertEnded(r, "stalled");

	const s = await approved();
	s.say(s.send, { t: "progress", n: 65536 });
	s.clock.advance(SETUP_MS - 1);
	assertEnded(s, "stalled", undefined, "send's first progress ends the setup window");
});

test("a progress `all` stops the stall clock; a get gone STALL_MS after it ends the room", async () => {
	let r = await approved();
	r.say(r.get, { t: "progress", n: 10 });
	r.say(r.send, { t: "progress", n: 100, all: true });
	r.clock.advance(SETUP_MS);
	assert.equal(r.room.ended, false, "no clock while the last part is written");
	r.room.closed(r.get);
	r.clock.advance(STALL_MS - 1000);
	const get2 = fakeSock();
	await r.room.connect("get", get2, true, r.getToken);
	r.clock.advance(STALL_MS);
	assert.equal(r.room.ended, false, "get came back");
	r.say(get2, { t: "progress", n: 11 });
	r.clock.advance(SETUP_MS);
	assert.equal(r.room.ended, false, "a progress after `all` starts no clock");
	r.say(get2, { t: "done" });
	assertEnded(r, "done", [r.send, get2]);

	r = await approved();
	r.say(r.get, { t: "progress", n: 10, all: true });
	r.room.closed(r.get);
	r.clock.advance(STALL_MS - 1);
	assert.equal(r.room.ended, false);
	r.clock.advance(1);
	assertEnded(r, "stalled", [r.send]);

	r = await approved();
	r.say(r.get, { t: "progress", n: 1 });
	r.room.closed(r.get);
	r.say(r.send, { t: "progress", n: 100, all: true });
	r.clock.advance(STALL_MS);
	assertEnded(r, "stalled", [r.send], "`all` while get is gone");

	for (const all of [false, 1, "yes"]) {
		r = await approved();
		r.say(r.get, { t: "progress", n: 1, all });
		assertEnded(r, "broken", undefined, `all: ${all}`);
	}
});

test("a refuse or cancel queued for a side whose socket is down reaches its back=1 within STALL_MS, then the end", async () => {
	let r = await approved();
	r.room.closed(r.send);
	r.say(r.get, { t: "refuse", why: "too little room" });
	assert.equal(r.room.ended, true);
	assert.deepEqual(r.get.closes, [1000]);
	r.clock.advance(STALL_MS - 1000);
	for (const [side, token] of [["send", r.getToken], ["send", ""], ["get", r.getToken]]) {
		const s = fakeSock();
		await r.room.connect(side, s, true, token);
		assert.deepEqual([s.got, s.closes], [[], [4404]], `${side} ${token === r.getToken ? "get's token" : "no token"}`);
	}
	const fresh = fakeSock();
	await r.room.connect("send", fresh);
	assert.deepEqual(fresh.closes, [4404], "a plain connect");
	const back = fakeSock();
	await r.room.connect("send", back, true, r.sendToken);
	assert.deepEqual(back.got, [{ t: "refuse", why: "too little room" }, { t: "end", why: "refused" }]);
	assert.deepEqual(back.closes, [1000]);
	const again = fakeSock();
	await r.room.connect("send", again, true, r.sendToken);
	assert.deepEqual(again.closes, [4404], "once");

	for (const wait of [STALL_MS - 1, STALL_MS]) {
		r = await joined();
		hellos(r);
		r.room.closed(r.get);
		r.say(r.send, { t: "cancel", why: "broken" });
		r.clock.advance(wait);
		const late = fakeSock();
		await r.room.connect("get", late, true, r.getToken);
		if (wait < STALL_MS) assert.deepEqual(late.got, [{ t: "cancel", why: "broken" }, { t: "end", why: "broken" }]);
		else assert.deepEqual([late.got, late.closes], [[], [4404]], "after STALL_MS");
		assert.equal(r.clock.live(), wait < STALL_MS ? 1 : 0);
	}
});
