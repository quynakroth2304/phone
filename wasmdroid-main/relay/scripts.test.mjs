// SPDX-License-Identifier: MIT
// Copyright (C) 2026 Aditya Salunkhe
// The relay scripts (relay.sh for macOS and Linux, relay.ps1 for Windows; the site serves them at /relay.sh and
// /relay.ps1, the programs under /relay/): both pin the same programs, the pins are a build's SHA256SUMS, what the
// program prints is the page's RELAY_SCRIPT_SAYS, the commands are the page's, and relay.sh runs a program only after
// its SHA-256 matched. No dependencies.
//
//   UNKERNEL_DIR=<unkernel tree> RELAY_BIN_DIR=<relay/build.sh OUT> node --test relay/scripts.test.mjs
//
// UNKERNEL_DIR (default: the unkernel submodule) holds the page's words (web/src/wasmdroid-text.ts); without it those
// checks are skipped. RELAY_BIN_DIR, a build, adds the checks against its files and runs this computer's program.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";

const HERE = path.dirname(new URL(import.meta.url).pathname);
const REPO = path.dirname(HERE);
const read = (f) => readFileSync(path.join(HERE, f), "utf8");
const SH = read("relay.sh"), PS1 = read("relay.ps1"), MAIN = read("main.go");
const TEXT = path.resolve(REPO, process.env.UNKERNEL_DIR || "unkernel", "web/src/wasmdroid-text.ts");
const PAGE = existsSync(TEXT) ? readFileSync(TEXT, "utf8") : null;
const BIN = process.env.RELAY_BIN_DIR ? path.resolve(process.env.RELAY_BIN_DIR) : null;
const NAMES = ["darwin-amd64", "darwin-arm64", "linux-amd64", "linux-arm64", "windows-amd64.exe", "windows-arm64.exe"].map((n) => `wasmdroid-relay-${n}`);
const RUN_SH = "curl -fsSL https://wasmdroid.dev/relay.sh | sh";
const RUN_PS1 = "irm https://wasmdroid.dev/relay.ps1 | iex";
const sha256 = (f) => createHash("sha256").update(readFileSync(f)).digest("hex");

/** The one value of `re`'s first group in `text`. */
function one(text, re, what) {
	const all = [...text.matchAll(new RegExp(re.source, `g${re.flags}`))];
	assert.equal(all.length, 1, `${what}: ${all.length} matches of ${re}`);
	return all[0][1];
}

/** The pinned lines: relay.sh's SUMS='...', relay.ps1's $Sums = @'...'@ (a here-string as written). */
const shSums = () => one(SH, /^SUMS='\n([^']*?)\n'$/m, "SUMS");
const ps1Sums = () => one(PS1.replace(/\r\n/g, "\n"), /^\t\$Sums = @'\n([^]*?)\n'@$/m, "$Sums");
/** main.go's string constant `name`. */
const goConst = (name) => JSON.parse(one(MAIN, new RegExp(`^\\t${name}\\s+= ("(?:[^"\\\\]|\\\\.)*")$`, "m"), name));
const goInt = (name) => Number(one(MAIN, new RegExp(`^\\t${name}\\s+= (\\d+)$`, "m"), name));

/** The page's RELAY_SCRIPT_SAYS, RELAY_LOCAL and relayCommand(os, host), read from its text file. */
function pageWords() {
	const local = one(PAGE, /^export const RELAY_LOCAL = "([^"]*)";$/m, "RELAY_LOCAL");
	const arr = one(PAGE, /^export const RELAY_SCRIPT_SAYS: readonly string\[\] = \[\n([^]*?)\n\];$/m, "RELAY_SCRIPT_SAYS");
	const says = [...arr.matchAll(/^\t(?:"([^"\\]*)"|`([^`\\]*)`),$/gm)].map((m) => m[1] ?? m[2].replaceAll("${RELAY_LOCAL}", local));
	assert.equal(says.length, arr.split("\n").length, "every line a plain string or a template with RELAY_LOCAL only");
	const cmd = one(PAGE, /^export const relayCommand = \(os: RelayOs, host: string\): string =>\n\t(.*);$/m, "relayCommand");
	const [, win, unix] = /^os === "windows" \? `([^`]*)` : `([^`]*)`$/.exec(cmd) ?? assert.fail(`relayCommand: ${cmd}`);
	return { local, says, command: (os, host) => (os === "windows" ? win : unix).replaceAll("${host}", host) };
}

/** A free port on 127.0.0.1. */
const freePort = () => new Promise((ok) => { const s = createServer().listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => ok(p)); }); });

/** This computer's program in a build, if it has one. */
function hostProgram() {
	const os = { darwin: "darwin", linux: "linux" }[process.platform], arch = { arm64: "arm64", x64: "amd64" }[process.arch];
	return BIN && os && arch && existsSync(path.join(BIN, `wasmdroid-relay-${os}-${arch}`)) ? `wasmdroid-relay-${os}-${arch}` : null;
}

/** Runs `cmd args`, waits for `lines` lines of stdout, sends SIGINT; resolves with its whole output and exit code. */
function runUntil(cmd, args, env, lines) {
	return new Promise((ok, no) => {
		const p = spawn(cmd, args, { env, stdio: ["ignore", "pipe", "pipe"] });
		let out = "", err = "", sent = false;
		const timer = setTimeout(() => { p.kill("SIGKILL"); no(new Error(`no ${lines} lines in 20 s: ${JSON.stringify(out)} ${err}`)); }, 20000);
		p.stdout.on("data", (d) => {
			out += d;
			if (!sent && out.split("\n").length > lines) { sent = true; p.kill("SIGINT"); }
		});
		p.stderr.on("data", (d) => { err += d; });
		p.on("close", (code, signal) => { clearTimeout(timer); ok({ out, err, code: code ?? signal }); });
	});
}

test("both scripts pin the same six programs, each with a SHA-256", () => {
	const sums = shSums();
	assert.equal(ps1Sums(), sums);
	const lines = sums.split("\n").map((l) => /^([0-9a-f]{64}) {2}(\S+)$/.exec(l) ?? assert.fail(`not a SHA256SUMS line: ${l}`));
	assert.deepEqual(lines.map((m) => m[2]), NAMES);
});

test("the pins are the build's SHA256SUMS, and each program has its SHA-256", { skip: !BIN && "no RELAY_BIN_DIR" }, () => {
	const sums = readFileSync(path.join(BIN, "SHA256SUMS"), "utf8");
	assert.equal(`${shSums()}\n`, sums);
	for (const l of sums.trim().split("\n")) {
		const [sum, name] = l.split("  ");
		assert.equal(sha256(path.join(BIN, name)), sum, name);
	}
	assert.deepEqual(readdirSync(BIN).sort(), [...NAMES, "SHA256SUMS"].sort());
});

test("each script fetches its system's programs from the site's /relay/, over HTTPS only", () => {
	assert.equal(one(SH, /^FROM=(\S+)$/m, "FROM"), "https://wasmdroid.dev/relay");
	assert.equal(one(PS1, /^\t\$From = '([^']*)'$/m, "$From"), "https://wasmdroid.dev/relay");
	const sh = Object.fromEntries([...SH.matchAll(/^\t([A-Za-z]+\/[a-z0-9_]+(?: \| [A-Za-z]+\/[a-z0-9_]+)*)\) name=(\S+) ;;$/gm)].map((m) => [m[1], m[2]]));
	assert.deepEqual(sh, {
		"Darwin/arm64": "wasmdroid-relay-darwin-arm64", "Darwin/x86_64": "wasmdroid-relay-darwin-amd64",
		"Linux/x86_64": "wasmdroid-relay-linux-amd64", "Linux/aarch64 | Linux/arm64": "wasmdroid-relay-linux-arm64",
	});
	const ps1 = Object.fromEntries([...PS1.matchAll(/^\t\t'([A-Z0-9]+)' \{ '(\S+)' \}$/gm)].map((m) => [m[1], m[2]]));
	assert.deepEqual(ps1, { AMD64: "wasmdroid-relay-windows-amd64.exe", ARM64: "wasmdroid-relay-windows-arm64.exe" });
	assert.match(SH, /curl -fsSL --proto '=https' -o "\$relay\.part" "\$FROM\/\$name"/);
	assert.match(PS1, /Invoke-WebRequest -Uri "\$From\/\$Name" -OutFile \$Part /);
	// The program runs from its folder only after its SHA-256 matched (checked, or fetched and checked).
	assert.match(SH, /\n\tif \[ "\$\(sha256 "\$relay"\)" != "\$sum" \]; then\n[^]*?\n\tfi\n[^]*?\n\texec "\$relay" -port "\$PORT" -origin "\$ORIGIN" <\/dev\/null\n\}\n\nmain "\$@"\n$/);
	assert.match(PS1, /\n\tif \(\(Get-Sha256 \$Relay\) -ne \$Sum\) \{\n[^]*?\n\t\}\n\n[^]*?Start-Process -FilePath \$Relay -ArgumentList "-port \$Port -origin `"\$Origin`""/);
	assert.match(PS1, /Get-FileHash -LiteralPath \$File -Algorithm SHA256/);
	assert.match(SH, /shasum -a 256 <"\$1"/);
	assert.match(SH, /sha256sum <"\$1"/);
});

test("the scripts' defaults are the program's: port 6001, the page's origin", () => {
	assert.equal(goInt("defaultPort"), 6001);
	assert.equal(goConst("defaultOrigin"), "https://wasmdroid.dev");
	assert.equal(one(SH, /^PORT=\$\{WASMDROID_RELAY_PORT:-(\d+)\}$/m, "PORT"), "6001");
	assert.equal(one(SH, /^ORIGIN=\$\{WASMDROID_RELAY_ORIGIN:-(\S+)\}$/m, "ORIGIN"), "https://wasmdroid.dev");
	assert.equal(one(PS1, /^\t\$Port = if \(\$env:WASMDROID_RELAY_PORT\) \{ \$env:WASMDROID_RELAY_PORT \} else \{ '(\d+)' \}$/m, "$Port"), "6001");
	assert.equal(one(PS1, /^\t\$Origin = if \(\$env:WASMDROID_RELAY_ORIGIN\) \{ \$env:WASMDROID_RELAY_ORIGIN \} else \{ '(\S+)' \}$/m, "$Origin"), "https://wasmdroid.dev");
});

test("what the program prints once it listens is the page's RELAY_SCRIPT_SAYS, at RELAY_LOCAL", { skip: !PAGE && `no ${TEXT} (set UNKERNEL_DIR)` }, () => {
	const { local, says } = pageWords();
	const port = goInt("defaultPort"), origin = goConst("defaultOrigin");
	const link = goConst("sayLink").replace("%s", origin).replace("%d", String(port));
	assert.deepEqual([goConst("sayRuns"), link, goConst("sayAllow")], says);
	assert.equal(local, `ws://127.0.0.1:${port}/`);
	assert.equal(goConst("sayStopped"), "The relay stopped.");
	assert.match(MAIN, /fmt\.Fprintf\(out, "%s\\n"\+sayLink\+"\\n%s\\n", sayRuns, r\.Origin, port, sayAllow\)/, "the three lines, in this order");
});

test("the commands: the scripts' own, the page's, and the program's for another port", { skip: !PAGE && `no ${TEXT} (set UNKERNEL_DIR)` }, () => {
	const { command } = pageWords();
	assert.equal(command("unix", "wasmdroid.dev"), RUN_SH);
	assert.equal(command("windows", "wasmdroid.dev"), RUN_PS1);
	assert.ok(SH.includes(`\n#   ${RUN_SH}\n`));
	assert.ok(PS1.includes(`\n#   ${RUN_PS1}\n`));
	// Each script names the other's command for the other system.
	assert.ok(SH.includes(`On Windows, run in PowerShell: ${RUN_PS1}"`));
	assert.ok(PS1.includes(`On macOS or Linux, run in a terminal: ${RUN_SH}"`));
	// The program's answer when the port is taken: the same command with WASMDROID_RELAY_PORT=6002, from its origin.
	assert.equal(goConst("retryUnix").replace("%s", "https://wasmdroid.dev"), RUN_SH.replace("| sh", "| WASMDROID_RELAY_PORT=6002 sh"));
	assert.equal(goConst("retryWindows").replace("%s", "https://wasmdroid.dev"), `$env:WASMDROID_RELAY_PORT = '6002'; ${RUN_PS1}`);
});

test("no Python, ASCII only, and relay.ps1 is one script block", () => {
	for (const t of [SH, PS1]) {
		assert.doesNotMatch(t, /python|pip |venv/i);
		// Windows PowerShell 5.1 reads a file without a BOM as ANSI.
		assert.match(t, /^[\t\n\r\x20-\x7e]*$/);
		assert.doesNotMatch(t, /tailscale/i);
	}
	assert.match(PS1, /\n& \{\n[^]*\n\}\n$/);
	const outside = PS1.replace(/@'\n[^]*?\n'@/g, "").match(/^\S/gm).join("");
	assert.equal(outside, "#".repeat(PS1.match(/^#/gm).length) + "&}", "nothing outside the block but comments");
	// relay.sh: no sudo, nothing written outside its folder.
	assert.doesNotMatch(SH.replace(/^#.*$/gm, ""), /\bsudo\b/, "no sudo but in its comments");
	assert.match(SH, /^\tdir=\$\{WASMDROID_RELAY_DIR:-\$HOME\/\.wasmdroid-relay\}$/m);
});

// relay.sh as a person runs it, with a stand-in curl that serves a build's files (or a wrong file), on this computer.
const SHELLS = ["sh", "dash"].filter((s) => spawnSync(s, ["-c", "exit 0"]).status === 0);
function stubCurl(mode) {
	const dir = mkdtempSync(path.join(tmpdir(), "relay-curl-"));
	// -o FILE URL: copies RELAY_BIN_DIR's file of the URL's name, or writes a program that says RAN.
	writeFileSync(path.join(dir, "curl"), `#!/bin/sh
while [ $# -gt 0 ]; do case $1 in -o) out=$2; shift ;; https://*) url=$1 ;; esac; shift; done
echo "$url" >>"${dir}/fetched"
case ${JSON.stringify(mode)} in
good) cp "$STUB_FROM/\${url##*/}" "$out" ;;
bad) printf '#!/bin/sh\\necho RAN\\n' >"$out" ;;
none) exit 22 ;;
esac
`);
	chmodSync(path.join(dir, "curl"), 0o755);
	return dir;
}
const fetched = (stub) => (existsSync(path.join(stub, "fetched")) ? readFileSync(path.join(stub, "fetched"), "utf8").trim().split("\n") : []);

test("relay.sh deletes a download whose SHA-256 differs and never runs it", { skip: !SHELLS.length && "no sh" }, () => {
	for (const shell of SHELLS) {
		const stub = stubCurl("bad"), home = mkdtempSync(path.join(tmpdir(), "relay-home-"));
		const r = spawnSync(shell, [path.join(HERE, "relay.sh")], { env: { PATH: `${stub}:/usr/bin:/bin:/usr/sbin:/sbin`, HOME: home }, encoding: "utf8" });
		assert.equal(r.status, 1, shell);
		assert.doesNotMatch(r.stdout + r.stderr, /RAN/);
		assert.match(r.stderr, /is not the program this script names \(its SHA-256 differs\), so it was deleted without running/);
		assert.deepEqual(readdirSync(path.join(home, ".wasmdroid-relay")), [], "nothing left");
		assert.equal(fetched(stub).length, 1);
		assert.match(fetched(stub)[0], /^https:\/\/wasmdroid\.dev\/relay\/wasmdroid-relay-(darwin|linux)-(amd64|arm64)$/);
	}
});

test("relay.sh refuses a port that is not one", () => {
	for (const port of ["0", "65536", "60a", "-1", "0600"]) {
		const r = spawnSync("sh", [path.join(HERE, "relay.sh")], { env: { PATH: "/usr/bin:/bin", HOME: tmpdir(), WASMDROID_RELAY_PORT: port }, encoding: "utf8" });
		assert.equal(r.status, 1, port);
		assert.equal(r.stderr, `WASMDROID_RELAY_PORT=${port}: give a port number from 1 to 65535.\n`);
	}
});

test("relay.sh fetches, checks and runs this computer's program, which prints the lines and stops on Ctrl+C; the next run fetches nothing", { skip: !hostProgram() && "no RELAY_BIN_DIR with this computer's program" }, async () => {
	for (const shell of SHELLS) {
		const home = mkdtempSync(path.join(tmpdir(), "relay-home-"));
		for (const round of [1, 2]) {
			const stub = stubCurl("good"), port = await freePort();
			const env = { PATH: `${stub}:/usr/bin:/bin:/usr/sbin:/sbin`, HOME: home, STUB_FROM: BIN, WASMDROID_RELAY_PORT: String(port) };
			const r = await runUntil(shell, [path.join(HERE, "relay.sh")], env, round === 1 ? 4 : 3);
			const fetching = round === 1 ? [`Fetching wasmdroid's relay into ${home}/.wasmdroid-relay...`] : [];
			assert.deepEqual(r.out.trimEnd().split("\n"), [
				...fetching,
				"Your relay runs on this computer.",
				`Open this link to use it: https://wasmdroid.dev/?wisp=ws://127.0.0.1:${port}/`,
				"Chrome may ask to let wasmdroid reach devices on your local network: allow it. Press Ctrl+C to stop the relay.",
				"The relay stopped.",
			], `${shell} round ${round}: ${r.err}`);
			assert.equal(r.code, 130);
			assert.equal(fetched(stub).length, round === 1 ? 1 : 0, "fetched once");
			assert.deepEqual(readdirSync(path.join(home, ".wasmdroid-relay")), [hostProgram()]);
			assert.equal(sha256(path.join(home, ".wasmdroid-relay", hostProgram())), one(shSums(), new RegExp(`^([0-9a-f]{64})  ${hostProgram()}$`, "m"), "pin"));
		}
		// A program changed in the folder is fetched again before it runs.
		const kept = path.join(home, ".wasmdroid-relay", hostProgram());
		cpSync(path.join(HERE, "relay.sh"), kept);
		const stub = stubCurl("good"), port = await freePort();
		const r = await runUntil(shell, [path.join(HERE, "relay.sh")], { PATH: `${stub}:/usr/bin:/bin:/usr/sbin:/sbin`, HOME: home, STUB_FROM: BIN, WASMDROID_RELAY_PORT: String(port) }, 4);
		assert.equal(fetched(stub).length, 1);
		assert.match(r.out, /The relay stopped\.\n$/);
	}
});

test("the program answers a taken port with the command for another one, exit status 3", { skip: !hostProgram() && "no RELAY_BIN_DIR with this computer's program" }, async () => {
	const ln = createServer().listen(0, "127.0.0.1");
	await new Promise((ok) => ln.on("listening", ok));
	const port = ln.address().port;
	try {
		const r = spawnSync(path.join(BIN, hostProgram()), ["-port", String(port)], { encoding: "utf8" });
		assert.equal(r.status, 3);
		assert.equal(r.stderr, `Port ${port} on this computer is in use: is the relay already running in another window? Stop what uses the port, or choose another one: curl -fsSL https://wasmdroid.dev/relay.sh | WASMDROID_RELAY_PORT=6002 sh\n`);
	} finally {
		ln.close();
	}
});
