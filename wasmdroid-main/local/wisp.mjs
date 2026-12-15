// SPDX-License-Identifier: MIT
// Copyright (C) 2026 Aditya Salunkhe
// The local relay: a Wisp v1 server (TCP streams multiplexed over one WebSocket) for the phone's internet, run by the
// local server on its /wisp/ route. TCP only; it connects to public addresses only (public-address.mjs, after DNS
// resolution); no speed cap. Packets: [type u8][stream id u32 LE][payload]: 0x01 CONNECT (stream type u8, port u16 LE,
// host name), 0x02 DATA, 0x03 CONTINUE (packets the client may send, u32 LE), 0x04 CLOSE (reason u8).
import { createHash } from "node:crypto";
import net from "node:net";
import { isPublicAddress, publicLookup } from "./public-address.mjs";

const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const MAX_MESSAGE = 1 << 20;
const CREDIT = 128;
// Close reasons.
const VOLUNTARY = 0x02, NETWORK_ERROR = 0x03, INVALID = 0x41, UNREACHABLE = 0x42, TIMEOUT = 0x43, REFUSED = 0x44, BLOCKED = 0x48;

/** One server frame: FIN, `opcode`, unmasked. */
function frame(opcode, payload) {
	const n = payload.length;
	const head = Buffer.alloc(n < 126 ? 2 : n < 65536 ? 4 : 10);
	head[0] = 0x80 | opcode;
	if (n < 126) head[1] = n;
	else if (n < 65536) {
		head[1] = 126;
		head.writeUInt16BE(n, 2);
	} else {
		head[1] = 127;
		head.writeBigUInt64BE(BigInt(n), 2);
	}
	return Buffer.concat([head, payload]);
}

/**
 * Completes a WebSocket handshake on an upgraded socket (RFC 6455) and calls `onMessage` with each binary message.
 * Returns { send(buffer), close(), socket } or null when the request is not a WebSocket handshake (answered 400).
 */
export function acceptWebSocket(req, socket, head, onMessage, onClose) {
	const key = req.headers["sec-websocket-key"];
	if (req.headers.upgrade?.toLowerCase() !== "websocket" || req.headers["sec-websocket-version"] !== "13" || typeof key !== "string") {
		socket.end("HTTP/1.1 400 Bad Request\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
		return null;
	}
	const accept = createHash("sha1").update(key + WS_GUID).digest("base64");
	socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
	socket.setNoDelay(true);
	let buf = head?.length ? Buffer.from(head) : Buffer.alloc(0);
	let parts = [], partsLength = 0, partsOpcode = 0, closed = false;
	const ws = {
		socket,
		send(payload) {
			if (!closed) socket.write(frame(0x2, payload));
		},
		close(code = 1000) {
			if (closed) return;
			closed = true;
			const body = Buffer.alloc(2);
			body.writeUInt16BE(code);
			socket.end(frame(0x8, body));
		},
	};
	socket.on("close", () => {
		closed = true;
		onClose?.();
		onClose = null;
	});
	socket.on("error", () => socket.destroy());
	const parse = () => {
		while (!closed && buf.length >= 2) {
			const fin = (buf[0] & 0x80) !== 0, opcode = buf[0] & 0x0f, masked = (buf[1] & 0x80) !== 0;
			let len = buf[1] & 0x7f, at = 2;
			if (len === 126) {
				if (buf.length < 4) return;
				len = buf.readUInt16BE(2);
				at = 4;
			} else if (len === 127) {
				if (buf.length < 10) return;
				const big = buf.readBigUInt64BE(2);
				if (big > BigInt(MAX_MESSAGE)) return ws.close(1009);
				len = Number(big);
				at = 10;
			}
			// Client frames must be masked.
			if (!masked) return ws.close(1002);
			if (len > MAX_MESSAGE) return ws.close(1009);
			if (buf.length < at + 4 + len) return;
			const mask = buf.subarray(at, at + 4);
			const payload = Buffer.from(buf.subarray(at + 4, at + 4 + len));
			for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i & 3];
			buf = buf.subarray(at + 4 + len);
			if (opcode === 0x8) return ws.close(1000);
			if (opcode === 0x9) {
				if (!closed) socket.write(frame(0xa, payload));
				continue;
			}
			if (opcode === 0xa) continue;
			if (opcode !== 0x0) {
				parts = [];
				partsLength = 0;
				partsOpcode = opcode;
			}
			parts.push(payload);
			partsLength += payload.length;
			if (partsLength > MAX_MESSAGE) return ws.close(1009);
			if (!fin) continue;
			const message = parts.length === 1 ? parts[0] : Buffer.concat(parts);
			parts = [];
			partsLength = 0;
			// Wisp speaks binary messages only.
			if (partsOpcode === 0x2) onMessage(message);
		}
	};
	socket.on("data", (d) => {
		buf = buf.length ? Buffer.concat([buf, d]) : d;
		parse();
	});
	parse();
	return ws;
}

const packet = (type, id, payload) => {
	const b = Buffer.alloc(5 + payload.length);
	b[0] = type;
	b.writeUInt32LE(id, 1);
	b.set(payload, 5);
	return b;
};
const closeReason = (code) =>
	code === "EBLOCKED" ? BLOCKED : code === "ECONNREFUSED" ? REFUSED : code === "ETIMEDOUT" ? TIMEOUT
		: code === "ENOTFOUND" || code === "EAI_AGAIN" || code === "EHOSTUNREACH" || code === "ENETUNREACH" ? UNREACHABLE : NETWORK_ERROR;

/**
 * Serves one Wisp client on an upgraded HTTP request. Options: log(text) for each stream that connects (with the address) or is refused;
 * isAllowed(ip) and lookup (net.connect's) decide where streams may go (default: public addresses only).
 */
export function acceptWisp(req, socket, head, opts = {}) {
	const log = opts.log ?? (() => {});
	const isAllowed = opts.isAllowed ?? isPublicAddress;
	const lookup = opts.lookup ?? publicLookup();
	const streams = new Map();
	let ws = null;
	const closeStream = (id, reason) => {
		if (!streams.delete(id)) return;
		ws.send(packet(0x04, id, [reason]));
	};
	const connect = (id, m) => {
		const type = m[5], port = m.readUInt16LE(6), host = m.subarray(8).toString("utf8");
		const where = net.isIPv6(host) ? `[${host}]:${port}` : `${host}:${port}`;
		if (type !== 0x01 || port === 0 || !host || host.length > 255 || streams.has(id) || id === 0) {
			log(`REFUSED ${where}: ${type !== 0x01 ? "not a TCP stream" : "invalid stream"}`);
			return ws.send(packet(0x04, id, [INVALID]));
		}
		if (net.isIP(host) && !isAllowed(host)) {
			log(`REFUSED ${where}: not a public address`);
			return ws.send(packet(0x04, id, [BLOCKED]));
		}
		const s = net.connect({ host, port, lookup, autoSelectFamily: true });
		const st = { s, open: false, queue: [], used: 0 };
		streams.set(id, st);
		s.setNoDelay(true);
		s.on("connect", () => {
			log(`CONNECT ${where} (${s.remoteAddress})`);
			st.open = true;
			for (const d of st.queue.splice(0)) s.write(d);
		});
		s.on("data", (d) => {
			ws.send(packet(0x02, id, d));
			// The browser reads slower than the host sends: wait for the WebSocket to drain.
			if (socket.writableNeedDrain) {
				s.pause();
				socket.once("drain", () => s.resume());
			}
		});
		s.on("error", (e) => {
			if (e.code === "EBLOCKED") log(`REFUSED ${where}: no public address`);
			else log(`${where}: ${e.code ?? e.message}`);
			closeStream(id, closeReason(e.code));
		});
		s.on("close", () => closeStream(id, VOLUNTARY));
	};
	const onMessage = (m) => {
		if (m.length < 5) return;
		const id = m.readUInt32LE(1);
		if (m[0] === 0x01) {
			if (m.length < 9) return ws.send(packet(0x04, id, [INVALID]));
			return connect(id, m);
		}
		const st = streams.get(id);
		if (!st) return;
		if (m[0] === 0x02) {
			const d = m.subarray(5);
			if (st.open) st.s.write(d);
			else st.queue.push(d);
			// Give the client its credit back once half is used and the host socket is not backed up.
			if (++st.used >= CREDIT / 2) {
				const give = () => {
					st.used = 0;
					if (streams.get(id) === st) ws.send(packet(0x03, id, [CREDIT & 255, CREDIT >> 8, 0, 0]));
				};
				if (st.s.writableNeedDrain) st.s.once("drain", give);
				else give();
			}
		} else if (m[0] === 0x04) {
			streams.delete(id);
			st.s.destroy();
		}
	};
	ws = acceptWebSocket(req, socket, head, onMessage, () => {
		for (const st of streams.values()) st.s.destroy();
		streams.clear();
	});
	if (!ws) return null;
	ws.send(packet(0x03, 0, [CREDIT & 255, CREDIT >> 8, 0, 0]));
	return ws;
}
