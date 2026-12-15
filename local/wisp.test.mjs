// SPDX-License-Identifier: MIT
// Copyright (C) 2026 Aditya Salunkhe
// node --test local/*.test.mjs: the relay on the local server's /wisp/ route, through Node's own WebSocket client.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import net from "node:net";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { serveLocal } from "./serve-local.mjs";
import { acceptWisp } from "./wisp.mjs";

const dir = mkdtempSync(path.join(tmpdir(), "wasmdroid-wisp-"));
const lines = [];
const server = await serveLocal({ site: dir, sets: dir, image: path.join(dir, "none.erofs"), port: 0, relayLog: (m) => lines.push(m) });
const PORT = server.address().port;
const ORIGIN = `http://127.0.0.1:${PORT}`;

// A TCP echo server on this computer: the relay must never reach it through a local address.
const reached = [];
const echo = net.createServer((s) => {
	reached.push(s.remoteAddress);
	s.pipe(s);
});
await new Promise((r) => echo.listen(0, "127.0.0.1", r));
const ECHO = echo.address().port;
after(() => {
	server.closeAllConnections();
	server.close();
	echo.close();
});

const packet = (type, id, payload) => {
	const b = Buffer.alloc(5 + payload.length);
	b[0] = type;
	b.writeUInt32LE(id, 1);
	Buffer.from(payload).copy(b, 5);
	return b;
};
const connectPacket = (id, host, port, type = 1) => {
	const p = Buffer.alloc(3 + Buffer.byteLength(host));
	p[0] = type;
	p.writeUInt16LE(port, 1);
	p.write(host, 3);
	return packet(0x01, id, p);
};

/** Opens a WebSocket and collects its messages; resolves once open (or rejects when refused). */
function open(url, origin = ORIGIN) {
	return new Promise((resolve, reject) => {
		const ws = new WebSocket(url, { headers: origin ? { origin } : {} });
		ws.binaryType = "arraybuffer";
		const got = [];
		const waiting = [];
		ws.onmessage = (e) => {
			got.push(Buffer.from(e.data));
			for (const w of waiting.splice(0)) w();
		};
		ws.next = async (pred = () => true, ms = 5000) => {
			const end = Date.now() + ms;
			for (;;) {
				const i = got.findIndex(pred);
				if (i >= 0) return got.splice(i, 1)[0];
				const left = end - Date.now();
				if (left <= 0) throw new Error("no such message");
				await new Promise((r) => {
					const t = setTimeout(r, left);
					waiting.push(() => { clearTimeout(t); r(); });
				});
			}
		};
		ws.onopen = () => resolve(ws);
		ws.onerror = () => reject(new Error("refused"));
	});
}
const closeOf = (id) => (m) => m[0] === 0x04 && m.readUInt32LE(1) === id;

test("the relay answers the page's own origin with the stream 0 credit", async () => {
	const ws = await open(`ws://127.0.0.1:${PORT}/wisp/`);
	const first = await ws.next();
	assert.equal(first[0], 0x03);
	assert.equal(first.readUInt32LE(1), 0);
	assert.ok(first.readUInt32LE(5) > 0);
	ws.close();
});

test("another origin, no origin, another host name or another path is refused", async () => {
	await assert.rejects(open(`ws://127.0.0.1:${PORT}/wisp/`, "https://example.org"));
	await assert.rejects(open(`ws://127.0.0.1:${PORT}/wisp/`, null));
	await assert.rejects(open(`ws://127.0.0.1:${PORT}/other/`));
	// A rebound name: the Host header is not this server's own.
	const status = await new Promise((resolve) => {
		const s = net.connect(PORT, "127.0.0.1", () => s.write(`GET /wisp/ HTTP/1.1\r\nHost: evil.test:${PORT}\r\nOrigin: http://evil.test:${PORT}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n`));
		s.once("data", (d) => { resolve(d.toString().split("\r\n")[0]); s.destroy(); });
	});
	assert.equal(status, "HTTP/1.1 403 Forbidden");
});

test("streams to private, loopback and link-local addresses are refused, by address or by name", async () => {
	const ws = await open(`ws://127.0.0.1:${PORT}/wisp/`);
	await ws.next();
	const targets = [["127.0.0.1", ECHO], ["localhost", ECHO], ["::1", ECHO], ["::ffff:127.0.0.1", ECHO], ["10.0.0.1", 80],
		["192.168.1.1", 80], ["169.254.169.254", 80], ["fe80::1", 80], ["0.0.0.0", ECHO]];
	let id = 1;
	for (const [host, port] of targets) {
		ws.send(connectPacket(id, host, port));
		const m = await ws.next(closeOf(id));
		assert.equal(m[5], 0x48, `${host}: close reason`);
		id++;
	}
	// UDP is not served.
	ws.send(connectPacket(id, "example.org", 53, 2));
	assert.equal((await ws.next(closeOf(id)))[5], 0x41);
	ws.close();
	assert.deepEqual(reached, []);
	assert.ok(lines.some((l) => l.startsWith("REFUSED 127.0.0.1:")));
	assert.ok(lines.some((l) => l.startsWith("REFUSED localhost:") && l.endsWith("no public address")));
});

test("a stream relays bytes both ways and closes (a test server allows this computer)", async () => {
	const h = http.createServer();
	h.on("upgrade", (req, socket, head) => acceptWisp(req, socket, head, { isAllowed: () => true }));
	await new Promise((r) => h.listen(0, "127.0.0.1", r));
	try {
		const ws = await open(`ws://127.0.0.1:${h.address().port}/`);
		await ws.next();
		ws.send(connectPacket(7, "127.0.0.1", ECHO));
		ws.send(packet(0x02, 7, Buffer.from("hello over wisp")));
		const data = await ws.next((m) => m[0] === 0x02 && m.readUInt32LE(1) === 7);
		assert.equal(data.subarray(5).toString(), "hello over wisp");
		// A large message comes back whole, in order.
		const big = Buffer.alloc(300_000, 7);
		ws.send(packet(0x02, 7, big));
		let n = 0;
		while (n < big.length) n += (await ws.next((m) => m[0] === 0x02 && m.readUInt32LE(1) === 7)).length - 5;
		assert.equal(n, big.length);
		ws.send(packet(0x04, 7, [0x02]));
		ws.close();
	} finally {
		h.closeAllConnections();
		h.close();
	}
	assert.equal(reached.length, 1);
});
