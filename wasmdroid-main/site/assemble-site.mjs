// Assembles a wasmdroid site (Workers static assets) from the build of one release's page: unkernel's web/.output/public
// of a build with KW_BASE=/<id>/, whose android-release.json says the release (id, path, the build a save of it records,
// the guest memory its phones run (memoryMiB: from v9; a build before names none and its entry stays without it), change
// lines). Each release is a frozen folder, so that its saved phones keep running (unkernel/web/src/releases.ts):
//   SITE/<id>/index.html (android.html) and every file it loads, found by scanning the page and each file it names for
//     the names of files in the build; SITE/<id>/_android/unkernel.wasm (KERNEL); for a release PREV_SITE lists, these are
//     written over PREV_SITE/<id>/ (the old build's files stay, so that tabs opened before a page-only fix find the
//     files they load later; a new release id starts clean, and PREV_SITE must have the listed folder);
//   SITE/lineage/...: the build's set manifests (the site's /lineage/, not a release's), over PREV_SITE's /lineage/ (a
//     kept release's page may name a set manifest this build no longer has);
//   every other kept release's folder, copied from the previous deploy folder PREV_SITE as its releases.json lists them
//     (none without PREV_SITE: the first kept release);
//   PREV_SITE's other root-level files (not its folders: a release that is no longer kept goes);
//   SITE/releases.json: the kept releases, latest last, this build's entry appended (or put in place of its own, for a
//     page-only fix, which must keep its build and memory and keeps its day); the day is RELEASE_DATE, else today in UTC;
//   SITE/index.html and SITE/licenses.md: copies of the latest release's page and licenses (the page's asset URLs are
//     absolute, under /<id>/; /licenses.md is where links before v7 point);
//   SITE/<id>/legal.html (the build's static Legal page: the page names it, so the scan finds it, and it is copied by
//     name as well; a build without it fails) and SITE/legal.html, a copy of the latest release's (for a page-only fix
//     of an older release, PREV_SITE's latest must have one; both are checked before the site folder is cleared);
//   SITE/relay.sh, SITE/relay.ps1 (RELAY_DIR, default the repo's relay/) and SITE/relay/<program> (RELAY_BIN_DIR:
//     relay/build.sh's folder); each program must have its SHA256SUMS line and both scripts must pin that SHA256SUMS;
//   SITE/_headers: cross-origin isolation everywhere; no-cache for /, /index.html, /releases.json, /legal, /legal.html and each release's page;
//     the relay's scripts as text/plain and its programs as application/octet-stream, none cached.
//   node site/assemble-site.mjs BUILD_PUBLIC_DIR SITE_DIR KERNEL      env: PREV_SITE, RELEASE_DATE, RELAY_DIR, RELAY_BIN_DIR
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const [pub, site, kernel] = process.argv.slice(2).map((p) => path.resolve(p));
const fail = (why) => { console.error(`assemble-site: ${why}`); process.exit(1); };
if (!pub || !site || !kernel) fail("usage: node assemble-site.mjs BUILD_PUBLIC_DIR SITE_DIR KERNEL");

// The local relay: each program against SHA256SUMS, and both scripts' pins against SHA256SUMS (else a script refuses
// its program), before the site folder is cleared.
if (!process.env.RELAY_BIN_DIR) fail("RELAY_BIN_DIR: the relay programs and their SHA256SUMS (relay/build.sh OUT)");
const relayDir = path.resolve(process.env.RELAY_DIR || fileURLToPath(new URL("../relay/", import.meta.url)));
const relayBin = path.resolve(process.env.RELAY_BIN_DIR);
const sums = readFileSync(path.join(relayBin, "SHA256SUMS"), "utf8");
const programs = sums.trimEnd().split("\n").map((l) => /^([0-9a-f]{64}) {2}(wasmdroid-relay-[a-z0-9]+-[a-z0-9]+(?:\.exe)?)$/.exec(l));
for (const [i, m] of programs.entries()) {
	if (!m) fail(`${relayBin}/SHA256SUMS line ${i + 1} is not a relay program's`);
	if (createHash("sha256").update(readFileSync(path.join(relayBin, m[2]))).digest("hex") !== m[1]) fail(`${m[2]} is not its SHA256SUMS line`);
}
const relayPins = {
	"relay.sh": /^SUMS='\n([^']*?)\n'$/m.exec(readFileSync(path.join(relayDir, "relay.sh"), "utf8"))?.[1],
	"relay.ps1": /^\t\$Sums = @'\r?\n([^]*?)\r?\n'@$/m.exec(readFileSync(path.join(relayDir, "relay.ps1"), "utf8"))?.[1]?.replace(/\r\n/g, "\n"),
};
for (const [f, pinned] of Object.entries(relayPins)) if (`${pinned}\n` !== sums) fail(`${relayDir}/${f} pins other programs than ${relayBin}/SHA256SUMS`);

// This build's release, as the page was built (unkernel/web/vite.config.ts, unkernel:android).
const HEX64 = /^[0-9a-f]{64}$/;
let rel;
try {
	rel = JSON.parse(readFileSync(path.join(pub, "android-release.json"), "utf8"));
} catch (e) {
	fail(`no android-release.json in ${pub} (${e.message}): build the android page with KW_ANDROID_KERNEL_URL, KW_ANDROID_DISTRO_URL and KW_BASE`);
}
if (typeof rel?.id !== "string" || !/^[\w.-]{1,32}$/.test(rel.id)) fail(`android-release.json has no release id: ${JSON.stringify(rel?.id)}`);
if (rel.path !== `/${rel.id}/`) fail(`release ${rel.id} was built for ${JSON.stringify(rel.path)}: build it with KW_BASE=/${rel.id}/`);
const b = rel.build;
if (!/^[0-9a-f]+$/.test(String(b?.kernel)) || !["image", "virgl", "glue"].every((k) => HEX64.test(String(b[k])))) fail(`release ${rel.id} names no whole build: ${JSON.stringify(b)}`);
if (!Array.isArray(rel.changes) || !rel.changes.length || !rel.changes.every((c) => typeof c === "string" && c.trim())) fail(`release ${rel.id} has no change lines`);
// The page reads a memory that is not a positive integer as a broken list, and an absent one as 2048 (v7's).
const wholeMiB = (n) => n === undefined || (Number.isSafeInteger(n) && n > 0);
const memOf = (r) => r.memoryMiB ?? 2048;
if (!wholeMiB(rel.memoryMiB)) fail(`release ${rel.id} names a memory that is not a whole number of MiB: ${JSON.stringify(rel.memoryMiB)}`);
const day = process.env.RELEASE_DATE || new Date().toISOString().slice(0, 10);
if (!/^\d{4}-\d\d-\d\d$/.test(day)) fail(`RELEASE_DATE=${day}: give YYYY-MM-DD`);

// The page's own URLs (src, href) are all under its release's path, so the copy at / loads the same files.
const page = readFileSync(path.join(pub, "android.html"), "utf8");
const off = [...page.matchAll(/\b(?:src|href)="(\/[^"]*)"/g)].map((m) => m[1]).filter((u) => !u.startsWith(rel.path));
if (off.length) fail(`android.html loads ${off.join(", ")} outside ${rel.path}: build it with KW_BASE=${rel.path}`);

// The kept releases before this one (PREV_SITE's list), this one appended or in place of its own.
let kept = [];
const prev = process.env.PREV_SITE ? path.resolve(process.env.PREV_SITE) : "";
// SITE_DIR is cleared below: it must not be PREV_SITE or hold it or sit in it, or the carry would read a cleared folder.
if (prev && (site === prev || site.startsWith(prev + path.sep) || prev.startsWith(site + path.sep))) fail(`SITE_DIR ${site} and PREV_SITE ${prev} are the same folder or one holds the other`);
if (prev) {
	try {
		kept = JSON.parse(readFileSync(path.join(prev, "releases.json"), "utf8"));
	} catch (e) {
		fail(`PREV_SITE ${prev} has no releases.json (${e.message})`);
	}
	if (!Array.isArray(kept)) fail(`${prev}/releases.json is not a list`);
	for (const r of kept) {
		if (typeof r?.id !== "string" || r.path !== `/${r.id}/`) fail(`${prev}/releases.json lists ${JSON.stringify(r)}`);
		if (r.id !== rel.id && !existsSync(path.join(prev, r.id, "index.html"))) fail(`${prev} lists ${r.id}, whose folder has no index.html`);
		if (!wholeMiB(r.memoryMiB)) fail(`${prev}/releases.json lists ${r.id} with a memory that is not a whole number of MiB: ${JSON.stringify(r.memoryMiB)}`);
	}
}
const entry = { id: rel.id, path: rel.path, date: day, build: { kernel: b.kernel, image: b.image, virgl: b.virgl, glue: b.glue }, ...(rel.memoryMiB === undefined ? {} : { memoryMiB: rel.memoryMiB }), changes: rel.changes };
const at = kept.findIndex((r) => r.id === rel.id);
if (at >= 0) {
	const was = kept[at].build;
	if (["kernel", "image", "virgl", "glue"].some((k) => was?.[k] !== b[k]))
		fail(`${rel.id} is kept with the build ${JSON.stringify(was)}; this build is ${JSON.stringify(b)}: a new build is a new release (its own id)`);
	if (memOf(kept[at]) !== memOf(rel))
		fail(`${rel.id} is kept with ${memOf(kept[at])} MiB phones; this build runs ${memOf(rel)} MiB: a new memory is a new release (its own id)`);
	if (!process.env.RELEASE_DATE) entry.date = kept[at].date;
	kept[at] = entry;
} else kept.push(entry);
const latest = kept.at(-1);

// The build's files the page loads: by name, as before.
const all = [];
(function walk(d) {
	for (const e of readdirSync(d, { withFileTypes: true })) {
		const f = path.join(d, e.name);
		if (e.isDirectory()) walk(f);
		else if (!/\.(br|gz|zst)$/.test(e.name)) all.push(path.relative(pub, f));
	}
})(pub);
const byName = new Map();
for (const f of all) (byName.get(path.basename(f)) ?? byName.set(path.basename(f), []).get(path.basename(f))).push(f);
const keep = new Set(["android.html"]);
const queue = ["android.html"];
while (queue.length) {
	const f = queue.pop();
	if (!/\.(html|js|mjs|css|json|webmanifest|svg|md)$/.test(f)) continue;
	const text = readFileSync(path.join(pub, f), "utf8");
	for (const m of text.matchAll(/[A-Za-z0-9_][A-Za-z0-9_.\-]*\.(?:js|mjs|css|wasm|png|json|webmanifest|svg|woff2?|ico|html|md|txt)\b/g)) {
		for (const hit of byName.get(m[0]) ?? []) {
			if (!keep.has(hit)) { keep.add(hit); queue.push(hit); }
		}
	}
}
// Never the main page's own entry pages or the images.
for (const f of [...keep]) if (/^distros\//.test(f)) keep.delete(f);

// The Legal page (web/public/legal.html): the page names it, so the scan above finds it; it is copied by name below too,
// so a page that stops naming it still ships it. A build without it is no site, and neither is a site whose latest
// release has none: for a page-only fix of an older release, the latest is PREV_SITE's. Both before the folder is cleared.
if (!existsSync(path.join(pub, "legal.html"))) fail("the build has no legal.html");
if (latest.id !== rel.id && !existsSync(path.join(prev, latest.id, "legal.html"))) fail(`the latest release ${latest.id} has no legal.html in ${prev}`);
// A release PREV_SITE lists keeps its folder's files (open tabs load them), so the folder must be there.
if (at >= 0 && !existsSync(path.join(prev, rel.id, "index.html")))
	fail(`${prev} lists ${rel.id} but has no ${rel.id}/index.html: the files its open tabs load cannot be kept`);

rmSync(site, { recursive: true, force: true });
mkdirSync(site, { recursive: true });
// PREV_SITE's set manifests and root-level files first: this build's, and the files made below, replace them.
const MADE = new Set(["index.html", "releases.json", "_headers", "relay.sh", "relay.ps1", "legal.html"]);
let carried = 0;
if (prev) {
	if (existsSync(path.join(prev, "lineage"))) cpSync(path.join(prev, "lineage"), path.join(site, "lineage"), { recursive: true });
	for (const e of readdirSync(prev, { withFileTypes: true })) {
		if (!e.isFile() || MADE.has(e.name)) continue;
		cpSync(path.join(prev, e.name), path.join(site, e.name));
		carried++;
	}
}
const dir = path.join(site, rel.id);
// The old build's files of this release go first; the build's files, legal.html and the kernel replace theirs.
let oldKept = 0;
if (at >= 0) {
	cpSync(path.join(prev, rel.id), dir, { recursive: true });
	const written = new Set(["index.html", "legal.html", "_android/unkernel.wasm", ...[...keep].filter((f) => f !== "android.html" && !f.startsWith("lineage/"))]);
	(function count(d) {
		for (const e of readdirSync(d, { withFileTypes: true })) {
			const f = path.join(d, e.name);
			if (e.isDirectory()) count(f);
			else if (!written.has(path.relative(dir, f).split(path.sep).join("/"))) oldKept++;
		}
	})(dir);
}
let inRelease = 0;
for (const f of keep) {
	// The set manifests are the site's (/lineage/); everything else is the release's.
	const to = f === "android.html" ? path.join(dir, "index.html") : f.startsWith("lineage/") ? path.join(site, f) : path.join(dir, f);
	if (to.startsWith(dir + path.sep)) inRelease++;
	mkdirSync(path.dirname(to), { recursive: true });
	cpSync(path.join(pub, f), to);
}
cpSync(path.join(pub, "legal.html"), path.join(dir, "legal.html"));
mkdirSync(path.join(dir, "_android"), { recursive: true });
cpSync(kernel, path.join(dir, "_android/unkernel.wasm"));
for (const r of kept) if (r.id !== rel.id) cpSync(path.join(prev, r.id), path.join(site, r.id), { recursive: true });
cpSync(path.join(site, latest.id, "index.html"), path.join(site, "index.html"));
if (existsSync(path.join(site, latest.id, "licenses.md"))) cpSync(path.join(site, latest.id, "licenses.md"), path.join(site, "licenses.md"));
cpSync(path.join(site, latest.id, "legal.html"), path.join(site, "legal.html"));
writeFileSync(path.join(site, "releases.json"), `${JSON.stringify(kept, null, "\t")}\n`);
for (const f of Object.keys(relayPins)) cpSync(path.join(relayDir, f), path.join(site, f));
mkdirSync(path.join(site, "relay"), { recursive: true });
for (const [, , name] of programs) cpSync(path.join(relayBin, name), path.join(site, "relay", name));
const noCache = ["/", "/index.html", "/releases.json", "/legal", "/legal.html", ...kept.flatMap((r) => [r.path, `${r.path}index.html`])];
writeFileSync(path.join(site, "_headers"),
	"/*\n  Cross-Origin-Opener-Policy: same-origin\n  Cross-Origin-Embedder-Policy: require-corp\n  Cross-Origin-Resource-Policy: same-origin\n" +
	noCache.map((p) => `${p}\n  Cache-Control: no-cache\n`).join("") +
	// The scripts are read in a browser tab before they are run; a new program keeps its name, so nothing is cached.
	"/relay.sh\n  Content-Type: text/plain; charset=utf-8\n  Cache-Control: no-cache\n/relay.ps1\n  Content-Type: text/plain; charset=utf-8\n  Cache-Control: no-cache\n" +
	"/relay/*\n  Content-Type: application/octet-stream\n  Cache-Control: no-cache\n");
console.log(`site: release ${rel.id} (${inRelease} files from the build + kernel) at ${rel.path}, ${keep.size - inRelease} set files at /lineage/, ` +
	`${kept.length - 1} kept release${kept.length === 2 ? "" : "s"} and ${carried} root file${carried === 1 ? "" : "s"} from ${prev || "no previous site"}; / is ${latest.id}; ` +
	`relay.sh, relay.ps1 and ${programs.length} relay programs; releases.json, _headers` +
	(at >= 0 ? `; kept ${oldKept} file${oldKept === 1 ? "" : "s"} of ${rel.id}'s previous build` : ""));
