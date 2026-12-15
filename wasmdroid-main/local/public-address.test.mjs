// SPDX-License-Identifier: MIT
// Copyright (C) 2026 Aditya Salunkhe
// node --test local/*.test.mjs: the relay's address rules.
import { test } from "node:test";
import assert from "node:assert/strict";
import { isPublicAddress, publicLookup } from "./public-address.mjs";

const PUBLIC = [
	"1.1.1.1", "8.8.8.8", "93.184.215.14", "100.63.255.255", "100.128.0.0", "172.15.255.255", "172.32.0.0", "192.169.0.1",
	"198.17.255.255", "198.20.0.0", "223.255.255.255", "11.0.0.1", "169.253.255.255",
	"2606:4700:4700::1111", "2a00:1450:4001:80b::200e", "2001:4860:4860::8888", "2001:200::1", "2003::1", "3ffe::1",
	"::ffff:8.8.8.8", "::ffff:808:808", "64:ff9b::808:808", "64:ff9b::8.8.8.8", "2606:4700::1%en0",
];
const REFUSED = [
	// IPv4: this network, private, shared, loopback, link-local, protocol assignments, documentation, benchmarking,
	// multicast, reserved, broadcast.
	"0.0.0.0", "0.1.2.3", "10.0.0.1", "10.255.255.255", "100.64.0.1", "100.127.255.255", "127.0.0.1", "127.255.255.254",
	"169.254.169.254", "172.16.0.1", "172.31.255.255", "192.0.0.1", "192.0.2.1", "192.88.99.1", "192.168.0.1",
	"192.168.255.255", "198.18.0.1", "198.19.255.255", "198.51.100.7", "203.0.113.9", "224.0.0.1", "239.255.255.250",
	"240.0.0.1", "255.255.255.255",
	// IPv6: unspecified, loopback, IPv4-compatible, mapped and NAT64 private IPv4, unique local, link-local, site-local,
	// multicast, discard, local NAT64, Teredo and other IETF assignments, documentation, 6to4, outside 2000::/3.
	"::", "::1", "::127.0.0.1", "::ffff:127.0.0.1", "::ffff:7f00:1", "::ffff:10.0.0.1", "::ffff:192.168.1.1",
	"64:ff9b::10.0.0.1", "64:ff9b::7f00:1", "fc00::1", "fd12:3456:789a::1", "fe80::1", "fe80::1%lo0", "febf::1",
	"fec0::1", "ff02::1", "ff05::1:3", "100::1", "64:ff9b:1::1", "2001::1", "2001:0:4136:e378::1", "2001:2::1",
	"2001:10::1", "2001:1ff::1", "2001:db8::1", "2001:db8:ffff::1", "2002:c0a8:101::1", "2002::1", "3fff::1",
	"3fff:fff::1", "4000::1", "5f00::1", "1::1", "::ffff:0:0",
	// Not addresses.
	"", "localhost", "example.org", "1.2.3", "1.2.3.4.5", "256.1.1.1", "[::1]", "::1::", null, undefined, 42,
];

test("public addresses are allowed", () => {
	for (const ip of PUBLIC) assert.equal(isPublicAddress(ip), true, ip);
});

test("private, loopback, link-local and other local addresses are refused", () => {
	for (const ip of REFUSED) assert.equal(isPublicAddress(ip), false, String(ip));
});

/** A resolver with fixed answers, in dns.lookup's shape. */
const resolver = (answers) => (name, opts, cb) => {
	const a = answers[name];
	if (!a) return cb(Object.assign(new Error(`${name}: not found`), { code: "ENOTFOUND" }));
	assert.equal(opts.all, true);
	cb(null, a.map((address) => ({ address, family: address.includes(":") ? 6 : 4 })));
};
const run = (lookup, name, opts) => new Promise((resolve) => lookup(name, opts, (err, ...rest) => resolve({ err, rest })));

test("a name is resolved and only its public addresses are answered", async () => {
	const lookup = publicLookup(resolver({
		"public.test": ["93.184.215.14", "2606:2800:21f:cb07:6820:80da:af6b:8b2c"],
		"mixed.test": ["127.0.0.1", "10.1.2.3", "93.184.215.14", "fe80::1"],
		"private.test": ["192.168.1.10", "fd00::5"],
		"loopback.test": ["127.0.0.1", "::1"],
		"mapped.test": ["::ffff:127.0.0.1"],
	}));
	let r = await run(lookup, "public.test", { all: true });
	assert.equal(r.err, null);
	assert.deepEqual(r.rest[0].map((a) => a.address), ["93.184.215.14", "2606:2800:21f:cb07:6820:80da:af6b:8b2c"]);
	r = await run(lookup, "mixed.test", { all: true });
	assert.deepEqual(r.rest[0].map((a) => a.address), ["93.184.215.14"]);
	r = await run(lookup, "mixed.test", {});
	assert.deepEqual(r.rest, ["93.184.215.14", 4]);
	for (const name of ["private.test", "loopback.test", "mapped.test"]) {
		r = await run(lookup, name, { all: true });
		assert.equal(r.err?.code, "EBLOCKED", name);
	}
	r = await run(lookup, "missing.test", { all: true });
	assert.equal(r.err?.code, "ENOTFOUND");
});
