#!/usr/bin/env bash
# Builds the wasmdroid page from ./unkernel as one release and assembles site/dist for Workers static assets
# (assemble-site.mjs): the release's folder /<id>/ (the android page as index.html, what it loads, the kernel at
# _android/unkernel.wasm), the kept releases' folders of the previous deploy folder PREV_SITE, /index.html (the latest
# release's page), /releases.json and _headers. The id is RELEASE in unkernel/web/src/releases.ts; the page is built
# for /<id>/ (KW_BASE).
# KW_WISP, when set, is the page's Wisp server (the phone has the internet); the image is not copied (the Worker serves /files/distros/android.erofs).
# REMAP_JSON: the served image's chunk map (default: android.erofs.remap.json in WASMDROID_IMAGE_DIR, when it is there);
# the site must carry it (check-remap.mjs), else the build fails.
# The local relay: relay/relay.sh and relay/relay.ps1 at the site's root, the programs of RELAY_BIN_DIR under /relay/.
# After the assembly: releases.json's entry of this release must name the build the page was built from, and / must
# load the latest release's files.
# Inputs (env): WASMDROID_ANDROID_KERNEL, WASMDROID_IMAGE_DIR, KW_KERNEL, KW_DISTROS, KW_GL, RELAY_BIN_DIR, PREV_SITE,
# RELEASE_DATE, REMAP_JSON; see the README.
set -euo pipefail
R=$(cd "$(dirname "$0")/.." && pwd)
T=${WASMDROID_UNKERNEL:-$R/unkernel}
KERNEL=${WASMDROID_ANDROID_KERNEL:?the built android kernel bundle (android-wasmdroid.wasm)}
SERVE=${WASMDROID_IMAGE_DIR:?a folder with android.erofs and android.id}
: "${KW_KERNEL:?the default kernel bundle (default.wasm)}" "${KW_DISTROS:?the distros folder}" "${KW_GL:?the GL build folder}"
: "${RELAY_BIN_DIR:?the relay programs and their SHA256SUMS (relay/build.sh OUT)}"
SITE=${SITE_DIR:-$R/site/dist} # env override: where the site is assembled
TEST_KEY=1x00000000000000000000AA
TURNSTILE_KEY=${TURNSTILE_KEY:-$TEST_KEY} # env override: the real site key for a deploy build (public)
DISTRO_URL=${DISTRO_URL:-/files/distros/android.erofs} # env override: the image's path on the site (a deploy names it by image id)
TURNSTILE_TEST=; [ "$TURNSTILE_KEY" != "$TEST_KEY" ] || TURNSTILE_TEST=1
KERNEL_SHA=${WASMDROID_ANDROID_KERNEL_SHA256:-$(tr -d '[:space:]' <"$R/site/android-kernel.sha256")} # env override or the file
PREV_SITE=${PREV_SITE:-} # env override: the previous deploy folder, whose kept releases the site keeps
REMAP_JSON=${REMAP_JSON:-}
[ -n "$REMAP_JSON" ] || [ ! -e "$SERVE/android.erofs.remap.json" ] || REMAP_JSON=$SERVE/android.erofs.remap.json
RELEASE=$(sed -n 's/^export const RELEASE = "\([A-Za-z0-9_.-]*\)";$/\1/p' "$T/web/src/releases.ts" 2>/dev/null || true)
[ -n "$RELEASE" ] || { echo "build-site.sh: $T/web/src/releases.ts names no RELEASE" >&2; exit 1; }
BASE=/$RELEASE/
mkdir -p "$R/logs"
log=${BUILD_LOG:-$R/logs/build-site.log}
[ "$(shasum -a 256 "$KERNEL" | cut -d' ' -f1)" = "$KERNEL_SHA" ] || { echo "build-site.sh: the kernel is not $KERNEL_SHA" >&2; exit 1; }
{
	echo "== build-site: $T at $(git -C "$T" rev-parse --short HEAD), release $RELEASE at $BASE, $(date '+%F %T'), image $SERVE ($DISTRO_URL), test key: ${TURNSTILE_TEST:-no}, previous site: ${PREV_SITE:-none}"
	cd "$T"
	env npm_config_update_notifier=false \
		KW_TURNSTILE_SITE_KEY=$TURNSTILE_KEY ${TURNSTILE_TEST:+KW_TURNSTILE_TEST=1} ${KW_WISP:+KW_WISP=$KW_WISP} \
		${KW_WASMDROID_LOCAL:+KW_WASMDROID_LOCAL=$KW_WASMDROID_LOCAL} \
		KW_KERNEL=$KW_KERNEL KW_DISTROS=$KW_DISTROS KW_GL=$KW_GL KW_VK=0 \
		KW_ANDROID_KERNEL=$KERNEL KW_ANDROID_DISTRO=$SERVE/android.erofs \
		KW_BASE=$BASE KW_ANDROID_KERNEL_URL=${BASE}_android/unkernel.wasm KW_ANDROID_DISTRO_URL=$DISTRO_URL \
		pnpm build:web
	echo "== build rc 0 $(date '+%F %T')"
} >"$log" 2>&1
echo "built; log $log"
PREV_SITE=$PREV_SITE RELEASE_DATE=${RELEASE_DATE:-} RELAY_DIR=$R/relay RELAY_BIN_DIR=$RELAY_BIN_DIR \
	node "$R/site/assemble-site.mjs" "$T/web/.output/public" "$SITE" "$KERNEL"
[ "$(shasum -a 256 "$SITE/$RELEASE/_android/unkernel.wasm" | cut -d' ' -f1)" = "$KERNEL_SHA" ] || { echo "build-site.sh: the site's kernel differs" >&2; exit 1; }
[ -z "$(find "$SITE" -size +25M)" ] || { echo "build-site.sh: a file over 25 MiB in the site" >&2; exit 1; }
# The kernels (binary) hold the string "mirror.unkernel.dev" as compiled-in data; the page text must not name them.
if grep -rIqE "wisp\.unkernel\.dev|mirror\.unkernel\.dev" "$SITE"; then echo "build-site.sh: unkernel's public hosts in the site's text files" >&2; exit 1; fi
if [ -n "$REMAP_JSON" ]; then
	node "$R/site/check-remap.mjs" "$SITE/$RELEASE" "$REMAP_JSON" || { echo "build-site.sh: the site does not carry the chunk map $REMAP_JSON" >&2; exit 1; }
fi
# The release's build facts against the files themselves (as unkernel/web/scripts/kernel.ts reads them), and / against the latest.
node --input-type=module - "$SITE" "$RELEASE" "$KERNEL" "$SERVE/android.erofs" "$T/web/.output/public/android-release.json" <<'EOF' || { echo "build-site.sh: releases.json does not name this build" >&2; exit 1; }
const { createHash } = await import("node:crypto");
const { createReadStream, existsSync, readFileSync, readdirSync } = await import("node:fs");
const path = await import("node:path");
const [site, id, kernel, image, builtRelease] = process.argv.slice(2);
const sha = (f) => new Promise((ok, no) => { const h = createHash("sha256"); createReadStream(f).on("data", (d) => h.update(d)).on("end", () => ok(h.digest("hex"))).on("error", no); });
const list = JSON.parse(readFileSync(path.join(site, "releases.json"), "utf8"));
const r = list.find((x) => x.id === id), latest = list.at(-1);
const virgl = readdirSync(path.join(site, id, "assets")).filter((d) => d.startsWith("virgl-")).map((d) => path.join(site, id, "assets", d));
const remap = `${image}.remap.json`;
const want = {
	kernel: /Linux version [^\0\n]*?\) #([0-9a-f]+) /.exec(readFileSync(kernel).toString("latin1"))?.[1],
	image: existsSync(remap) ? JSON.parse(readFileSync(remap, "utf8")).imageSha256 : await sha(image),
	virgl: virgl.length === 1 ? await sha(path.join(virgl[0], "virgl.wasm")) : `${virgl.length} renderer folders`,
	glue: virgl.length === 1 ? await sha(path.join(virgl[0], "virgl.mjs")) : `${virgl.length} renderer folders`,
};
let bad = 0;
const check = (what, ok, got) => { console.log(`${ok ? "ok  " : "FAIL"} ${what}${ok ? "" : `: ${got}`}`); if (!ok) bad++; };
check(`releases.json lists ${id} at /${id}/`, r?.path === `/${id}/`, JSON.stringify(r?.path));
for (const k of ["kernel", "image", "virgl", "glue"]) check(`${id}'s ${k} ${String(want[k]).slice(0, 12)}`, r?.build?.[k] === want[k], r?.build?.[k]);
const built = JSON.parse(readFileSync(builtRelease, "utf8")), mib = (n) => (n === undefined ? "none named" : `${n} MiB`);
check(`${id}'s memory as built (${mib(built.memoryMiB)})`, r?.memoryMiB === built.memoryMiB, mib(r?.memoryMiB));
check(`/ is the latest's page (${latest.id})`, readFileSync(path.join(site, "index.html")).equals(readFileSync(path.join(site, latest.id, "index.html"))), "differs");
const urls = [...readFileSync(path.join(site, "index.html"), "utf8").matchAll(/\b(?:src|href)="(\/[^"]*)"/g)].map((m) => m[1]);
check(`/ loads ${urls.length} files, all under ${latest.path} and in the site`, urls.length > 0 && urls.every((u) => u.startsWith(latest.path) && existsSync(path.join(site, u))), urls.join(" "));
const headers = readFileSync(path.join(site, "_headers"), "utf8");
for (const p of ["/", "/index.html", "/releases.json", ...list.flatMap((x) => [x.path, `${x.path}index.html`])]) check(`_headers: ${p} no-cache`, headers.includes(`\n${p}\n  Cache-Control: no-cache\n`), "missing");
check("_headers: /* cross-origin isolated", headers.startsWith("/*\n  Cross-Origin-Opener-Policy: same-origin\n  Cross-Origin-Embedder-Policy: require-corp\n"), "missing");
for (const p of ["/relay.sh", "/relay.ps1"]) check(`${p}: in the site, text/plain`, existsSync(path.join(site, p)) && headers.includes(`\n${p}\n  Content-Type: text/plain; charset=utf-8\n`), "missing");
check("/relay/: six programs, application/octet-stream", readdirSync(path.join(site, "relay")).length === 6 && headers.includes("\n/relay/*\n  Content-Type: application/octet-stream\n"), "missing");
console.log(`release check: ${bad ? `${bad} FAILED` : "all ok"} (${list.map((x) => x.id).join(", ")}; latest ${latest.id})`);
process.exit(bad ? 1 : 0);
EOF
