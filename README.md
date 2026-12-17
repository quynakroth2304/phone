<h1 align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/wasmdroid-header-dark.svg">
    <img src="docs/wasmdroid-header-light.svg" width="549" alt="wasmdroid">
  </picture>
</h1>

wasmdroid is an independent open-source project. It is not affiliated with, endorsed or sponsored by Google LLC, the LineageOS project or microG. Android and Google Play are trademarks of Google LLC. See [Legal](https://wasmdroid.dev/legal).

For the wasmdroid mascot, where it is modelled on the Android robot: The Android robot is reproduced or modified from work created and shared by Google and used according to terms described in the [Creative Commons 3.0 Attribution License](https://creativecommons.org/licenses/by/3.0/).

Android 15, 16 and 17 (LineageOS 22.2, 23.2 and 24) running entirely in a browser tab: https://wasmdroid.dev

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/page-dark.png">
    <img src="docs/screenshots/page-light.png" width="74%" alt="wasmdroid.dev on a computer: Android's home screen on the stage, with the controls and the settings beside it">
  </picture>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/phone.png">
    <img src="docs/screenshots/phone-light.png" width="21%" alt="The page on a phone-sized window: the phone on top, its controls in two rows under it">
  </picture>
</p>
<p align="center"><sub>On a computer and on a phone-sized window, dark or light as your GitHub theme</sub></p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/apps.png">
    <img src="docs/screenshots/apps-light.png" width="49%" alt="Android's app drawer in the phone: the apps that come with it">
  </picture>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/aurora.png">
    <img src="docs/screenshots/aurora-light.png" width="49%" alt="Aurora Store in the phone, on its home screen after an anonymous login">
  </picture>
</p>
<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/fennec.png">
    <img src="docs/screenshots/fennec-light.png" width="49%" alt="Fennec in the phone showing Wikipedia's Android article, with Private relay chosen under Internet">
  </picture>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/files.png">
    <img src="docs/screenshots/files-light.png" width="49%" alt="Add files: the portal beside the phone sends a 300 MB file into the phone's Download folder">
  </picture>
</p>
<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/terminal.png">
    <img src="docs/screenshots/terminal-light.png" width="49%" alt="The root terminal beside the phone: uname -a, Android 17, arm64-v8a and 4 CPUs">
  </picture>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/relay-guide.png">
    <img src="docs/screenshots/relay-guide-light.png" width="49%" alt="The private relay guide: open a terminal, run one command, then Use my relay">
  </picture>
</p>
<p align="center"><sub>The app drawer · Aurora Store · A website in Fennec through a private relay · Add files · the root terminal · the private relay guide</sub></p>

Built on [unkernel](https://github.com/pithings/unkernel) by Pooya Parsa (@pi0): the Linux kernel compiled to
WebAssembly. The Android port lives in the fork in `./unkernel` (branch `wasmdroid/v3`).

## What you can do

- Choose Android 15, 16 or 17, then start it in a tab: the phone is ready to touch about 2.6 s after Start.
- Each version keeps its own saved phone and its own data. Save and switch saves your phone, then opens another
  version; it gets that version's files while it saves. A shared phone or a phone file opens on its own version.
- Use the phone on a stage with its controls beside it. The settings have two groups: Phone (CPUs 4 or 8, Screen
  1080p or 1440p, Theme Auto, Dark or Light) and Internet (wasmdroid's relay or a private relay). Android 15 and 16
  start from one saved phone, 1440p with 4 CPUs; Android 17 has saved phones for both screens and both CPU counts.
- Browse the internet in the phone.
- Sign in with a Google account (Google Play services through microG) and install apps with Aurora Store.
- Install your own apps: drop or pick a `.apk`, or an app bundle (`.apks`, `.xapk`, `.apkm`). Games in `.xapk` files
  get their game data.
- Move files in and out of the phone. Add files puts files from your computer in the phone's Download folder. Get files
  saves the phone's files to your computer: one file, or a folder's files as one `.zip`. On a wide window a portal
  beside the phone takes dropped files.
- Open a root terminal into the phone: Terminal, beside the phone. On a phone or a narrow window it is a line console.
- Save my phone in this browser and continue it later, or download the phone as one file and load it on another
  computer.
- Share your phone with someone on a call (Beta). Press Share and send them the link. You both see two check words:
  read them to each other, then press Send. The phone goes from your browser straight to theirs, and they go on with
  their own copy, logins included. They download no phone first.
- Run a private relay: the phone's internet then goes through your own computer, with no speed cap. One command
  fetches a small program ([relay/](relay/README.md)), checks its SHA-256 and runs it on 127.0.0.1. No Python,
  nothing else to install. The page's relay guide has the command and a Use my relay button, which restarts Android
  with it.
- Read What's new, Report a problem, Delete download, Restart Android.

## How it works

unkernel runs the real Linux kernel as WebAssembly. For Android there is a kernel variant with binder, BPF and a touch
screen. LineageOS's arm64 code runs on unkernel's arm64 emulator, whose JIT translates it to WebAssembly, on 4 or 8
CPUs that share one memory.

Android draws with OpenGL ES through Mesa's virgl driver. virglrenderer, compiled to WebAssembly, replays the drawing
on WebGL2.

The page restores a snapshot of a phone that has already booted (a cold boot takes about a minute). Before you press
Start it downloads the snapshot plus the part of the system image (about 750 to 850 MB, by version) that a restored
phone reads first (about 400 MB in all); the rest streams in after Start. Everything is kept in the browser (OPFS) and
checked by SHA-256, so the next visit downloads nothing.

The phone has internet: its network card speaks Wisp (TCP and UDP over one WebSocket) to a relay, the one chosen
under Internet in the settings. wasmdroid's relay is a Wisp server in Finland. It lets in only visitors who passed the
captcha, carries TCP to web ports at up to 3 MB/s per visitor, passes the encrypted connections on and keeps no record
of them. A private relay is a Wisp server of the visitor's own: `relay/` on their computer (127.0.0.1, port 6001,
wasmdroid's page only), or one on their server behind HTTPS. The phone's traffic then leaves through that connection,
UDP too.

Add files, Get files and the terminal reach Android through the guest's tty server. A file goes in as Android's shell
user through Android's own storage view, as an app's download does, and Android's media index is told, so the Files
app lists it.

Share saves the phone, then sends it over a WebRTC data channel, encrypted, straight from one browser to the other. A
room on the Worker carries only the two pages' set-up and progress messages. The link's secret sits after its `#`,
which no request carries, and both pages derive the room and the check words from it.

## Limits

- Chrome, Edge, Firefox or Opera on a computer, or Chrome on an Android phone. Brave works after its Shields are turned
  off for the site (the page tells Brave users what to change). The page checks for the features it needs (JSPI, WebGL2),
  not for browser names.
- The phone uses 2048 MB of memory, with 4 or 8 CPUs. The browser's own memory comes on top.
- No iPhone or iPad yet.
- Graphics: it needs WebGL2; NVIDIA and AMD on Windows and Mali on phones work.
- Internet in the phone, through wasmdroid's relay: TCP to web ports only (no UDP), up to 3 MB/s per visitor.
  Through a private relay: no speed cap, UDP too.
- The private relay's script runs on computers only. On a phone, use a Wisp server of your own behind HTTPS.
- The private relay on Windows (`relay.ps1` and the Windows programs) is built but not yet tried on a Windows PC.
- Share needs the two browsers to connect directly. Some networks block that, such as phone networks, offices and
  hotels: download a copy and send the file instead.
- Files: Add files takes files, not folders. One save from Get files is up to 1 GB.
- arm64 apps only.

## Run it locally

wasmdroid also runs on your own computer, from the files of a GitHub release.

You need Node.js 22 or later, about 1.4 GB of free disk (2.2 GB with every phone), and Chrome, Edge, Firefox or Opera.

```
git clone https://github.com/Aditya1404Sal/wasmdroid
cd wasmdroid
node local/run.mjs
```

Then open http://127.0.0.1:8497. Ctrl+C stops it.

- The local run serves Android 17 only.
- The first run downloads the page, the Android image and the phone for 1080 with 4 CPUs (about 1.3 GB) into
  `local-data/`, and checks each file's SHA-256. Later runs download nothing.
- The other phones (1440, 8 CPUs) download when you pick them in the page. `node local/run.mjs --all` downloads them
  all at once.
- Only the computer that runs it can open the page: the page needs a secure connection, and without HTTPS a browser
  gives one only to 127.0.0.1. On a phone, use https://wasmdroid.dev.
- The phone's internet goes through your own connection, with no speed cap: the local server is its relay
  (`ws://127.0.0.1:8497/wisp/`), so there is no private relay to run. It carries TCP (no UDP) to public addresses
  only, never to your own network.
- The page has no human check and no Share.

To build the page, the image or the phones yourself, see [Build and deploy](#build-and-deploy-outline).

## Repo layout

```
unkernel/   git submodule: the Android port of unkernel (branch wasmdroid/v3)
worker/     the Cloudflare Worker that serves the private bucket (worker.mjs, its tests, file-bucket.mjs, wrangler.jsonc)
            and Share's rooms (share-room.mjs, a Durable Object)
site/       build-site.sh builds the page from ./unkernel as one release; assemble-site.mjs puts it in site/dist
            (git-ignored) beside the kept releases; check-remap.mjs (the image's chunk map) and site-keep.test.mjs
relay/      the private relay: relay.sh and relay.ps1 (served at /relay.sh and /relay.ps1), the Go program they fetch from
            /relay/ (wasmdroid-relay, a Wisp server on 127.0.0.1), build.sh and their tests; see relay/README.md
local/      local.sh and serve-local.mjs: a local stand-in for the Worker, the bucket and Turnstile; run.mjs (Run it
            locally), wisp.mjs (its relay) and make-release.mjs (its release's files, listed in release.json)
deploy/     r2-put.mjs (upload to R2), wr.sh (wrangler with the token), secrets.sh, upload.sh, smoke.sh
```

## Build and deploy (outline)

Clone with `git clone --recurse-submodules`. The site needs inputs that are built with the fork's `guest/` and `kernel/`
tooling (see `unkernel/guest/README.md`, "The android image"): the Android kernel bundle, the image folder
(`android.erofs` and `android.id`), the default kernel, the distros folder and the GL build. The scripts read them
from environment variables:

| Variable | What it is | Default |
| --- | --- | --- |
| `WASMDROID_ANDROID_KERNEL` | the built Android kernel bundle (`android-wasmdroid.wasm`) | required |
| `WASMDROID_ANDROID_KERNEL_SHA256` | the sha256 that bundle must have | the line in `site/android-kernel.sha256` |
| `WASMDROID_IMAGE_DIR` | folder with `android.erofs` and `android.id` | required (local server: `./image`) |
| `KW_KERNEL` | the default kernel bundle (`default.wasm`) | required |
| `KW_DISTROS` | the distros folder | required |
| `KW_GL` | the GL build folder | required |
| `WASMDROID_UNKERNEL` | the unkernel tree | `./unkernel` |
| `TURNSTILE_KEY` | the public Turnstile site key for a deploy build | Cloudflare's test key |
| `KW_WISP` | the page's Wisp server, the site's own `/wisp/` route (e.g. `wss://wasmdroid.dev/wisp/`) | none: no internet |
| `RELAY_BIN_DIR` | the relay programs and their `SHA256SUMS` (`relay/build.sh OUT`); the scripts must pin these sums | required |
| `DISTRO_URL` | the image's path on the site (a deploy names it by image id) | `/files/distros/android.erofs` |
| `SITE_DIR` | where the site is assembled | `site/dist` |
| `BUILD_LOG` | the build log | `logs/build-site.log` |
| `PREV_SITE` | the previous deploy folder, whose kept releases stay in the site (see Releases below) | none: only this release |
| `RELEASE_DATE` | the release's day in `releases.json` (`YYYY-MM-DD`) | today (UTC); a rebuild of a kept release keeps its day |
| `REMAP_JSON` | the served image's chunk map, which the built page must carry | `$WASMDROID_IMAGE_DIR/android.erofs.remap.json` when it exists |
| `SET_DIR` | the snapshot sets: `<resolution>/<look>/home.kwsnap.gz` and `data.kwsparse.gz` | `./set` |
| `SET_PREFIX` | the sets' path in the bucket and on the site (`upload.sh`, `smoke.sh`); the page reads its sets under `lineage/v6`, so set `SET_PREFIX=lineage/v6` | `lineage/v5` |
| `IMAGE_FILE` | local server: the image file | `$WASMDROID_IMAGE_DIR/android.erofs` |
| `PORT` | local server port | `8497` |
| `STOP`, `DELAY_MS`, `COOKIE_MAX_AGE`, `READ_LOG` | local server test knobs (daily-stop answer, delay, cookie age, read log file) | off |
| `WRANGLER_BIN` | the wrangler executable | `wrangler` on PATH |

1. `relay/build.sh OUT` builds the local relay's programs (Go 1.26.4) into a folder outside the repo: `RELAY_BIN_DIR`.
2. `site/build-site.sh` builds the page and assembles `site/dist` (see Releases below), with the relay's scripts at
   `/relay.sh` and `/relay.ps1` and its programs under `/relay/`.
3. `local/local.sh up` serves it locally on 127.0.0.1 (with `SET_DIR` and `WASMDROID_IMAGE_DIR` set).
4. `deploy/upload.sh` uploads the image and the snapshot sets to R2.
5. `deploy/secrets.sh worker/wrangler.jsonc` sets the Worker's secrets (`WISP_KEY` too when `WISP_KEY_FILE` names
   the Wisp server's key file), then `deploy/wr.sh deploy`.
6. `deploy/smoke.sh <base URL> <image path>` checks the deployed site from outside.

Releases: each release of the page is a folder of the site. Its id is `RELEASE` in `unkernel/web/src/releases.ts`;
`site/build-site.sh` builds the page for `/<id>/` and puts it, what it loads and the kernel in `site/dist/<id>/`. `/` is
a copy of the latest release's page, and `/releases.json` lists the kept releases, latest last, with the build each one
runs. A saved phone continues only on a page of its own build, so a deploy keeps the earlier releases: `PREV_SITE` is
the previous deploy folder (apart from `SITE_DIR`: neither may hold the other), and each release its `releases.json`
lists is copied from it. A rebuild of a listed release (a page-only fix) must have the same build and memory; it keeps
that release's old files, which tabs opened before the deploy still load, and its day, unless `RELEASE_DATE` gives
one. Without `PREV_SITE` the site holds only this release. With `REMAP_JSON` the build fails unless the page carries
that chunk map. After the assembly the script checks that `releases.json` names this build and that `/` loads the
latest release's files. `node --test site/site-keep.test.mjs` tests the assembly and the chunk map check.

For a Run it locally release, build the page with `KW_WASMDROID_LOCAL=1` (the page's texts for a local run),
the phones' manifests in `unkernel/web/public/lineage/v6/`, `KW_WISP=ws://127.0.0.1:8497/wisp/` and `DISTRO_URL`
naming the image by the first 16 hex digits of its SHA-256 (`/files/distros/android-<16 hex digits>.erofs`). Then
`node local/make-release.mjs --tag TAG --site SITE --image FILE --sets SETS --out OUT` puts the release's files and
their `SHA256SUMS` in `OUT` (the page without the private relay's files) and writes `local/release.json`.
`node --test local/*.test.mjs` tests the local run's relay (`local/wisp.mjs`).

The deploy scripts read the Cloudflare token, account id, R2 keys and Turnstile secret from
`~/.config/wasmdroid/cloudflare.env` and never print them. The snapshot sets are made with test tools that are not in
this repo yet.

The internet: the Worker's `/wisp/` route takes the page's WebSocket only with the session cookie and the site's own
Origin, then passes it to the Wisp server (`https://wisp.wasmdroid.dev/wisp/` in `worker/worker.mjs`) with the
`X-Wisp-Key` header and the visitor's address in `X-Real-IP` (IPv6 by /64). The Wisp server itself is not in this
repo: wisp-server-python behind Caddy, which checks the key; per-visitor limits, no UDP, and a firewall that lets it
reach only public addresses on web ports.

A private relay: `relay/` is a small Wisp server for one's own computer, so the phone's internet goes through that
computer's connection (TCP and UDP, no per-visitor limit). `curl -fsSL https://wasmdroid.dev/relay.sh | sh` (or
`irm https://wasmdroid.dev/relay.ps1 | iex` on Windows) fetches the program for that computer, checks its SHA-256 and
runs it on 127.0.0.1; it takes wasmdroid's page only and refuses that computer and its local network. Nothing to
install first: no Python.

## Running and measuring on an LG G8X (Snapdragon 855)

The local run works on the phone itself, through Termux:

1. Install Termux (the F-Droid build), then `pkg install nodejs-lts git`. Clone with
   `git clone --recurse-submodules` (the `unkernel` submodule is needed to build the page; `run.mjs` itself
   serves a release's prebuilt page).
2. Keep the phone awake and the apps unthrottled: `termux-wake-lock`, and Settings → Battery → unrestricted
   for both Termux and Chrome. Do not run the sustained test while charging: heat throttles the Snapdragon
   855 and skews every number.
3. `node local/run.mjs` (the first run downloads the release's files, about 1.3 GB, into `local-data/`), then
   open `http://127.0.0.1:8497/` in Chrome. The phone boots by itself once the files are ready
   (`?autostart=0` restores the old wait-at-Start behavior); sound starts at the first touch, as a browser
   needs a user gesture for audio.
4. Measure with `?perf=1` (the HUD in the page's corner): warm the guest for 60 s, press **Reset & start**,
   run the fixed five-minute workload of [MEASURE.md](./MEASURE.md), then **Copy JSON** and fill
   [RESULTS.md](./RESULTS.md). The G8X panel is 60 Hz, so `observedFps` there is bounded by 60; `?refresh=90`
   or `?refresh=120` is meaningful only on a viewer display that physically supports that rate.

The page-only knobs the local server injects (`local/perf-patch.js`, schema `wasmdroid-perf-v2`):
`perfDesync=0` (the `#fb` canvas's `desynchronized` hint), `perfOpaque=0` (`alpha:false`), `perfTouch=0`
(the touch CSS), `perfKeepAlive=0` (the screen Wake Lock, the hidden-tab keep-alive worker and the held Web
Lock), `perfGovernor=0` (the frame-time thermal suspicion marker), `autostart=0`. Each keeps the 1080p
resolution; change one per A/B run. Source-side knobs (`unkernel/web`): `?refresh=60..240` (the guest's EDID
rate), `?autostart=0`, plus the existing `?cpus=4|8`, `?sound=0`, `?snapshots=0`.

The snapshot sets are made with test tools that are not in this repo yet, so a change of CPUs, memory or the
guest's init needs a fresh set: without a matching one the page cold-boots (about a minute), and Save my phone
stores the result in the browser as the next start's phone.

## License

MIT for this repo (see `LICENSE`). The relay's programs also carry Go's standard library (BSD-3-Clause) and
[github.com/coder/websocket](https://github.com/coder/websocket) (ISC): `relay/LICENSES.md`. The `unkernel` submodule
keeps its own licenses: GPL-2.0-or-later unless a file says otherwise, GPL-2.0-only for the Linux kernel patches, and
MIT for the JavaScript SDK and the page (`js/`, `web/`).
The Android images that the site serves, one per Android version, hold LineageOS and six F-Droid apps (Calculator, Notes and File Manager from Fossify, Etar, Fennec F-Droid and Aurora Store) and microG, each under its own license. [Legal](https://wasmdroid.dev/legal) lists the sources of each version.
# phone
