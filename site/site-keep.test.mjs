// SPDX-License-Identifier: MIT
// Copyright (C) 2026 Aditya Salunkhe
// assemble-site.mjs keeps the previous build's files of its own release; check-remap.mjs reads the asset the page loads.
//   node --test site/site-keep.test.mjs
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const tmps = [];
after(() => { for (const t of tmps) rmSync(t, { recursive: true, force: true }); });
const tmp = () => { const t = mkdtempSync(path.join(os.tmpdir(), "site-keep-")); tmps.push(t); return t; };
const put = (root, rel, text) => { const f = path.join(root, rel); mkdirSync(path.dirname(f), { recursive: true }); writeFileSync(f, text); };
const hex = (c) => c.repeat(64);
const buildOf = { kernel: "5dd79a65f14c", image: hex("a"), virgl: hex("b"), glue: hex("c") };
const entry = (id, date) => ({ id, path: `/${id}/`, date, build: buildOf, memoryMiB: 2048, changes: ["c"] });

/** The relay fixture, the kernel, a build of release `id` and a PREV_SITE with v7 and v9 (`withV9Folder`: v9's folder). */
function fixture(id, withV9Folder = true) {
	const root = tmp();
	const prog = "wasmdroid-relay-linux-amd64";
	const line = `${createHash("sha256").update("relay").digest("hex")}  ${prog}`;
	put(root, `bin/${prog}`, "relay");
	put(root, "bin/SHA256SUMS", `${line}\n`);
	put(root, "relay/relay.sh", `SUMS='\n${line}\n'\n`);
	put(root, "relay/relay.ps1", `\t$Sums = @'\n${line}\n'@\n`);
	put(root, "kernel.wasm", "KERNEL");
	put(root, "pub/android.html", `<script src="/${id}/assets/android-NEW.js"></script><link href="/${id}/assets/android-NEW.css">`);
	put(root, "pub/assets/android-NEW.js", "new js");
	put(root, "pub/assets/android-NEW.css", "new css");
	put(root, "pub/legal.html", "new legal");
	put(root, "pub/android-release.json", JSON.stringify({ ...entry(id, "x"), date: undefined }));
	put(root, "prev/releases.json", JSON.stringify([{ ...entry("v7", "2026-12-01"), build: { ...buildOf, kernel: "1111" } }, entry("v9", "2026-12-12")]));
	put(root, "prev/v7/index.html", "v7 page");
	put(root, "prev/v7/legal.html", "v7 legal");
	if (withV9Folder) {
		put(root, "prev/v9/index.html", "old page");
		put(root, "prev/v9/legal.html", "old legal");
		put(root, "prev/v9/_android/unkernel.wasm", "OLDKERNEL");
		for (const n of ["android-OLD.js", "android-OLD.css", "android-wterm-OLD.js"]) put(root, `prev/v9/assets/${n}`, `old ${n}`);
	}
	return root;
}
const run = (root) => spawnSync(process.execPath, [path.join(here, "assemble-site.mjs"), path.join(root, "pub"), path.join(root, "site"), path.join(root, "kernel.wasm")], {
	encoding: "utf8",
	env: { ...process.env, PREV_SITE: path.join(root, "prev"), RELAY_DIR: path.join(root, "relay"), RELAY_BIN_DIR: path.join(root, "bin") },
});
/** Every file under `dir` as relative path -> bytes. */
const tree = (dir) => {
	const out = {};
	(function walk(d) {
		for (const e of readdirSync(d, { withFileTypes: true })) {
			const f = path.join(d, e.name);
			if (e.isDirectory()) walk(f);
			else out[path.relative(dir, f)] = readFileSync(f, "utf8");
		}
	})(dir);
	return out;
};
const read = (root, rel) => readFileSync(path.join(root, rel), "utf8");

test("a page-only fix keeps the previous build's files of its release", () => {
	const root = fixture("v9");
	const r = run(root);
	assert.equal(r.status, 0, r.stderr);
	for (const n of ["android-OLD.js", "android-OLD.css", "android-wterm-OLD.js"]) assert.equal(read(root, `site/v9/assets/${n}`), `old ${n}`);
	assert.equal(read(root, "site/v9/assets/android-NEW.js"), "new js");
	assert.equal(read(root, "site/v9/index.html"), read(root, "pub/android.html"));
	assert.equal(read(root, "site/v9/legal.html"), "new legal");
	assert.equal(read(root, "site/v9/_android/unkernel.wasm"), "KERNEL");
	assert.match(r.stdout, /kept 3 files of v9's previous build/);
	assert.equal(JSON.parse(read(root, "site/releases.json")).find((e) => e.id === "v9").date, "2026-12-12");
});

test("a new release id carries nothing into its own folder", () => {
	const root = fixture("v10");
	const r = run(root);
	assert.equal(r.status, 0, r.stderr);
	assert.ok(existsSync(path.join(root, "site/v10/assets/android-NEW.js")));
	assert.ok(!existsSync(path.join(root, "site/v10/assets/android-OLD.js")));
	assert.deepEqual(tree(path.join(root, "site/v9")), tree(path.join(root, "prev/v9")));
	assert.doesNotMatch(r.stdout, /previous build/);
});

test("a file in both builds' assets takes the new bytes", () => {
	const root = fixture("v9");
	put(root, "prev/v9/assets/android-NEW.css", "old css");
	put(root, "prev/v9/assets/android-NEW.js", "old js");
	const r = run(root);
	assert.equal(r.status, 0, r.stderr);
	assert.equal(read(root, "site/v9/assets/android-NEW.css"), "new css");
	assert.equal(read(root, "site/v9/assets/android-NEW.js"), "new js");
	assert.equal(read(root, "site/v9/assets/android-OLD.js"), "old android-OLD.js");
});

test("SITE_DIR equal to PREV_SITE or holding it fails before anything is cleared", () => {
	for (const [site, prev] of [["prev", "prev"], ["prev/inner", "prev"], ["", "prev"]]) {
		const root = fixture("v9");
		const s = path.join(root, site);
		put(root, "prev/marker", "m");
		const r = spawnSync(process.execPath, [path.join(here, "assemble-site.mjs"), path.join(root, "pub"), s, path.join(root, "kernel.wasm")], {
			encoding: "utf8",
			env: { ...process.env, PREV_SITE: path.join(root, prev), RELAY_DIR: path.join(root, "relay"), RELAY_BIN_DIR: path.join(root, "bin") },
		});
		assert.equal(r.status, 1, `${site}|${prev}`);
		assert.match(r.stderr, /same folder or one holds the other/);
		assert.equal(read(root, "prev/marker"), "m");
		assert.equal(read(root, "prev/v9/index.html"), "old page");
	}
});

test("a PREV_SITE that lists the release without its folder fails before the site folder is cleared", () => {
	const root = fixture("v9", false);
	put(root, "site/marker", "m");
	const r = run(root);
	assert.equal(r.status, 1);
	assert.match(r.stderr, /lists v9 but has no v9\/index\.html/);
	assert.equal(read(root, "site/marker"), "m");
});

test("check-remap reads the asset the page loads", () => {
	const root = tmp();
	const H = hex("d"), sha16 = "0123456789abcdef";
	const asset = (front) => `x;distro:{url:"/files/distros/android-${sha16}.erofs",sha256:"${sha16}${"0".repeat(48)}",imageSha256:"${H}",front:{bytes:${front}},remap:{chunkSize:4,served:[0,1]},pieces:[]};`;
	put(root, "site/assets/android-NEW.js", asset(10));
	put(root, "site/assets/android-AAA.js", asset(11));
	put(root, "map.json", JSON.stringify({ chunkSize: 4, served: [0, 1], front: 10, imageSha256: H }));
	const check = (page) => {
		put(root, "site/index.html", page);
		return spawnSync(process.execPath, [path.join(here, "check-remap.mjs"), path.join(root, "site"), path.join(root, "map.json")], { encoding: "utf8" });
	};
	assert.equal(check('<script src="/v9/assets/android-NEW.js"></script>').status, 0);
	assert.equal(check('<script src="/v9/assets/android-AAA.js"></script>').status, 1);
	const none = check("<p>no asset</p>");
	assert.equal(none.status, 2);
	assert.match(none.stderr, /index\.html loads no android asset/);
});
