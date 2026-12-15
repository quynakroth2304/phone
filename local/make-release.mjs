// SPDX-License-Identifier: MIT
// Copyright (C) 2026 Aditya Salunkhe
// Stages the files of a local-run release (what local/run.mjs downloads) in OUT, and writes local/release.json:
//   wasmdroid-page.zip                    the assembled site (site/build-site.sh with KW_WASMDROID_LOCAL=1 and
//                                         KW_WISP=ws://127.0.0.1:8497/wisp/), without the private relay's files
//   android-<sha16>.erofs                 the image, named as the page loads it
//   set-<resolution>-<cpus>cpus-<file>    each phone's snapshot and data disk, checked against its manifest
//   SHA256SUMS
// The phones' manifests are the site's own (/lineage/**.json, built into the page); each must equal SETS' copy.
//   node local/make-release.mjs --tag TAG --site DIR --image FILE --sets DIR --out DIR
//   SETS: the sets folder as the site serves it under /lineage/v6/ (<resolution>/set.json, <resolution>/<look>/...)
import { createHash } from "node:crypto";
import { copyFileSync, constants, createReadStream, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { crc32, deflateRawSync } from "node:zlib";
import { parseArgs } from "node:util";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SETS_PATH = "lineage/v6";
const RESOLUTIONS = ["1080", "1440"];
// The private relay's scripts and programs (assemble-site.mjs): a local run's page never offers them, its relay is wisp.mjs.
const LEFT_OUT = new Set(["relay.sh", "relay.ps1", "relay"]);
const { values: a } = parseArgs({ options: { tag: { type: "string" }, site: { type: "string" }, image: { type: "string" }, sets: { type: "string" }, out: { type: "string" } } });
for (const k of ["tag", "site", "image", "sets", "out"]) if (!a[k]) throw new Error(`give --${k}`);
if (!/^[\w.-]+$/.test(a.tag)) throw new Error(`--tag ${a.tag}: letters, digits, dots and dashes`);
const site = path.resolve(a.site), sets = path.resolve(a.sets), out = path.resolve(a.out);
if (existsSync(out) && readdirSync(out).length) throw new Error(`${out} is not empty`);
mkdirSync(out, { recursive: true });

const sha256 = (file) => new Promise((resolve, reject) => {
	const h = createHash("sha256");
	createReadStream(file).on("data", (d) => h.update(d)).on("end", () => resolve(h.digest("hex"))).on("error", reject);
});
const entry = async (name, extra = {}) => {
	const file = path.join(out, name);
	return { name, size: statSync(file).size, sha256: await sha256(file), ...extra };
};

/** A zip of every file under `dir` but LEFT_OUT (sorted, deflated, all dated 1980-01-01), so the same site makes the same zip. */
function zipFolder(dir) {
	const files = [];
	(function walk(d) {
		for (const e of readdirSync(d, { withFileTypes: true }).sort((x, y) => (x.name < y.name ? -1 : 1))) {
			if (d === dir && LEFT_OUT.has(e.name)) continue;
			const f = path.join(d, e.name);
			if (e.isDirectory()) walk(f);
			else if (e.isFile()) files.push(f);
		}
	})(dir);
	const locals = [], centrals = [];
	let offset = 0;
	for (const f of files) {
		const name = Buffer.from(path.relative(dir, f).split(path.sep).join("/"));
		const data = readFileSync(f);
		const packed = deflateRawSync(data, { level: 9 });
		const stored = packed.length >= data.length;
		const body = stored ? data : packed;
		const crc = crc32(data);
		const local = Buffer.alloc(30);
		local.writeUInt32LE(0x04034b50, 0);
		local.writeUInt16LE(20, 4);
		local.writeUInt16LE(0x0800, 6); // UTF-8 names
		local.writeUInt16LE(stored ? 0 : 8, 8);
		local.writeUInt16LE(0, 10);
		local.writeUInt16LE(0x21, 12); // 1980-01-01
		local.writeUInt32LE(crc, 14);
		local.writeUInt32LE(body.length, 18);
		local.writeUInt32LE(data.length, 22);
		local.writeUInt16LE(name.length, 26);
		local.writeUInt16LE(0, 28);
		const central = Buffer.alloc(46);
		central.writeUInt32LE(0x02014b50, 0);
		central.writeUInt16LE(20, 4);
		local.copy(central, 6, 4, 26); // version needed .. uncompressed size
		central.writeUInt16LE(name.length, 28);
		central.writeUInt32LE(offset, 42);
		locals.push(local, name, body);
		centrals.push(central, name);
		offset += local.length + name.length + body.length;
	}
	const cd = Buffer.concat(centrals);
	const end = Buffer.alloc(22);
	end.writeUInt32LE(0x06054b50, 0);
	end.writeUInt16LE(files.length, 8);
	end.writeUInt16LE(files.length, 10);
	end.writeUInt32LE(cd.length, 12);
	end.writeUInt32LE(offset, 16);
	return Buffer.concat([...locals, cd, end]);
}

// The page. / is a copy of the latest release's page, whose files are under its folder /<id>/ (site/build-site.sh).
for (const f of ["index.html", "releases.json"]) if (!existsSync(path.join(site, f))) throw new Error(`${site} has no ${f}`);
const assets = path.join(site, JSON.parse(readFileSync(path.join(site, "releases.json"), "utf8")).at(-1).path, "assets");
writeFileSync(path.join(out, "wasmdroid-page.zip"), zipFolder(site));
const page = await entry("wasmdroid-page.zip");

// The image, under the name the page loads it by.
const imageSha = await sha256(a.image);
const imageName = `android-${imageSha.slice(0, 16)}.erofs`;
const pageText = readdirSync(assets).filter((f) => f.endsWith(".js")).map((f) => readFileSync(path.join(assets, f), "utf8")).join("\n");
if (!pageText.includes(`/files/distros/${imageName}`)) throw new Error(`the page does not load /files/distros/${imageName}: build it with DISTRO_URL=/files/distros/${imageName}`);
copyFileSync(a.image, path.join(out, imageName), constants.COPYFILE_FICLONE);
const image = await entry(imageName, { key: `distros/${imageName}` });

// The phones: one per resolution and CPU count, as each set.json lists them.
const phones = [];
for (const res of RESOLUTIONS) {
	const setJson = path.join(res, "set.json");
	const mine = readFileSync(path.join(sets, setJson));
	if (!mine.equals(readFileSync(path.join(site, SETS_PATH, setJson)))) throw new Error(`${setJson}: the site's differs from ${sets}'s`);
	const set = JSON.parse(mine);
	for (const [cpus, looks] of Object.entries(set.cpus)) {
		for (const manifestPath of Object.values(looks)) {
			const rel = path.join(res, manifestPath);
			const m = readFileSync(path.join(sets, rel));
			if (!m.equals(readFileSync(path.join(site, SETS_PATH, rel)))) throw new Error(`${rel}: the site's differs from ${sets}'s`);
			const manifest = JSON.parse(m);
			const files = [];
			for (const part of [manifest.snapshot, manifest.data]) {
				const from = path.join(sets, path.dirname(rel), part.file);
				const name = `set-${res}-${cpus}cpus-${part.file}`;
				copyFileSync(from, path.join(out, name), constants.COPYFILE_FICLONE);
				const e = await entry(name, { key: `${SETS_PATH}/${path.dirname(rel).split(path.sep).join("/")}/${part.file}` });
				if (e.sha256 !== part.sha256 || e.size !== part.size) throw new Error(`${from}: not the file ${rel} names`);
				files.push(e);
			}
			phones.push({ id: `${res}-${cpus}`, label: `${res}, ${cpus} CPUs`, files });
		}
	}
}
// The first phone is the one the first run downloads: 1080 with 4 CPUs.
phones.sort((x, y) => (x.id === "1080-4" ? -1 : y.id === "1080-4" ? 1 : 0));

const all = [page, image, ...phones.flatMap((p) => p.files)];
for (const f of all) if (f.size >= 2 * 1024 ** 3) throw new Error(`${f.name}: ${f.size} B, over GitHub's 2 GiB limit for a release file`);
writeFileSync(path.join(out, "SHA256SUMS"), all.map((f) => `${f.sha256}  ${f.name}\n`).sort().join(""));
const release = {
	tag: a.tag,
	url: `https://github.com/Aditya1404Sal/wasmdroid/releases/download/${a.tag}/`,
	page,
	image,
	phones,
};
writeFileSync(path.join(HERE, "release.json"), JSON.stringify(release, null, "\t") + "\n");
const mb = (n) => `${(n / 1e6).toFixed(0)} MB`;
console.log(`${out}: ${all.length} files, ${mb(all.reduce((n, f) => n + f.size, 0))}; local/release.json written`);
for (const f of all) console.log(`  ${f.name}  ${mb(f.size)}`);
