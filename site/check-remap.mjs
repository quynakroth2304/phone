// The pre-deploy check of a built site whose image is served through a chunk map: the page's Served.distro (read out of
// the site's android asset) must carry the map of JSON (the image's .remap.json): its remap, front and imageSha256, and
// an image URL named by the served file's sha16 (distros/android-<16 hex digits of distro.sha256>.erofs). A site built
// without the map (the file copied away from its json) has no remap and fails here.
// The asset is the android-*.js that SITE_DIR/index.html loads (a release folder can hold the old build's files too).
//   node site/check-remap.mjs SITE_DIR JSON    exit 0: all ok; 1: a mismatch (each printed); 2: usage or no android asset
import { readFileSync } from "node:fs";
import path from "node:path";

const [site, jsonFile] = process.argv.slice(2);
if (!site || !jsonFile) { console.error("usage: check-remap.mjs SITE_DIR JSON"); process.exit(2); }

/** The object literal that starts at `key:{` in `js` (braces matched, strings skipped), evaluated. */
function literal(js, key) {
	const at = js.indexOf(`${key}:{`);
	if (at < 0) throw new Error(`no ${key} in the site's assets`);
	let i = at + key.length + 1, depth = 0, q = null;
	for (; i < js.length; i++) {
		const c = js[i];
		if (q) { if (c === "\\") i++; else if (c === q) q = null; continue; }
		if (c === '"' || c === "'" || c === "`") q = c;
		else if (c === "{") depth++;
		else if (c === "}" && --depth === 0) break;
	}
	return new Function(`return (${js.slice(at + key.length + 1, i + 1)})`)();
}

const dir = path.join(site, "assets");
const loaded = /src="[^"]*\/assets\/(android-[^"/]+\.js)"/.exec(readFileSync(path.join(site, "index.html"), "utf8"))?.[1];
if (!loaded) { console.error(`check-remap: ${site}/index.html loads no android asset`); process.exit(2); }
const js = readFileSync(path.join(dir, loaded), "utf8");
if (!js.includes("distro:{url:")) { console.error(`check-remap: ${loaded} in ${dir} has no served image`); process.exit(2); }
const d = literal(js.slice(js.indexOf("distro:{url:")), "distro");
const j = JSON.parse(readFileSync(jsonFile, "utf8"));
let bad = 0;
const check = (what, ok, got) => { console.log(`${ok ? "ok  " : "FAIL"} ${what}${ok ? "" : `: ${got}`}`); if (!ok) bad++; };
check("the page has a chunk map (Served.distro.remap)", !!d.remap, "none: the site was built without the image's .remap.json");
if (d.remap) {
	check(`chunk size ${j.chunkSize}`, d.remap.chunkSize === j.chunkSize, d.remap.chunkSize);
	check(`map of ${j.served.length} chunks equals the json's`, d.remap.served.length === j.served.length && d.remap.served.every((s, g) => s === j.served[g]),
		`${d.remap.served.length} entries, first difference at ${d.remap.served.findIndex((s, g) => s !== j.served[g])}`);
}
check(`front ${j.front} B`, d.front?.bytes === j.front, d.front ? `${d.front.bytes} B` : "none");
check(`imageSha256 ${String(j.imageSha256).slice(0, 12)}…`, d.imageSha256 === j.imageSha256, d.imageSha256);
const sha16 = String(d.sha256).slice(0, 16);
check(`image URL named by the served file's sha16 (android-${sha16}.erofs)`, d.url.endsWith(`/android-${sha16}.erofs`), d.url);
console.log(`check-remap: ${bad ? `${bad} FAILED` : "all ok"} (site ${site}, served ${String(d.sha256).slice(0, 12)}…, ${d.pieces?.length ?? 0} pieces)`);
process.exit(bad ? 1 : 0);
