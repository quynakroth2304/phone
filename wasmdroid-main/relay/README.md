<!-- SPDX-License-Identifier: MIT -->
<!-- Copyright (C) 2026 Aditya Salunkhe -->

# wasmdroid's local relay

The phone on wasmdroid.dev reaches the internet through a Wisp server (TCP and UDP over one WebSocket). wasmdroid runs
one in Finland; this folder is the one you can run on your own computer instead, so the phone's traffic goes through
your own connection. The page's relay guide gives the one-line commands:

```
curl -fsSL https://wasmdroid.dev/relay.sh | sh        # macOS, Linux
irm https://wasmdroid.dev/relay.ps1 | iex             # Windows (PowerShell 5.1 or newer)
```

- `relay.sh`, `relay.ps1`: the scripts the site serves at `/relay.sh` and `/relay.ps1`. Each picks this computer's
  program, fetches it from `https://wasmdroid.dev/relay/` into `~/.wasmdroid-relay` only when that folder does not hold
  it yet, checks its SHA-256 against the one the script pins, and runs it. They need nothing but curl or PowerShell: no
  Python, no administrator rights, nothing outside their folder.
- `wasmdroid-relay` (the Go files here, module `wasmdroid-relay`): a Wisp v1 server on 127.0.0.1 only (port 6001, or
  `WASMDROID_RELAY_PORT` through the scripts). It takes a WebSocket only from the page's origin
  (`https://wasmdroid.dev`, or `WASMDROID_RELAY_ORIGIN`), and refuses connections to this computer, to its networks and
  to the special address ranges (loopback, private, link-local, unique local, 100.64.0.0/10, multicast, reserved,
  documentation, 6to4; the IPv4 address inside IPv4-mapped and NAT64 addresses), checked after the name lookup on the
  address it connects to. It writes no log, prints the page's link once it listens, and stops on Ctrl+C. In a terminal
  it shows a banner (the mascot, the wordmark and those lines in a box); with `NO_COLOR` set, `TERM=dumb`, or its output
  in a pipe or a file, it prints the plain lines. So it does in a terminal narrower than 73 columns and in a Windows
  console outside Windows Terminal; under 107 columns the banner has no mascot.
- `build.sh`: the build of the six programs the scripts fetch, and their `SHA256SUMS`.
- `scripts.test.mjs`: the scripts' checks (Node, no dependencies); `go test ./...`: the program's.

## Build

With Go 1.26.4 (`build.sh` asks for exactly that version, so that the bytes match):

```
relay/build.sh /path/outside/the/repo
```

It writes `wasmdroid-relay-{darwin,linux}-{amd64,arm64}`, `wasmdroid-relay-windows-{amd64,arm64}.exe` and
`SHA256SUMS`. The build is reproducible: no cgo, no file paths, no build id and no version-control stamp in the
programs, so the same source and the same Go give the same bytes. After a change to the program, paste the new
`SHA256SUMS` into both scripts (relay.sh's `SUMS`, relay.ps1's `$Sums`). The site's assembly (`site/build-site.sh`,
`RELAY_BIN_DIR`) refuses programs whose sums differ from the scripts' pins.

## Check the SHA-256s

Build it yourself and compare your `SHA256SUMS` with the lines in `relay.sh` (or `relay.ps1`), or check what the site
serves, for example on a Mac with Apple silicon:

```
curl -fsSL https://wasmdroid.dev/relay/wasmdroid-relay-darwin-arm64 | shasum -a 256
```

## Tests

```
cd relay && go test ./...
UNKERNEL_DIR=<the unkernel tree> RELAY_BIN_DIR=<build.sh's folder> node --test relay/scripts.test.mjs
```

## Licenses

MIT. The programs also carry Go's standard library (BSD-3-Clause) and
[github.com/coder/websocket](https://github.com/coder/websocket) (ISC); `LICENSES.md` has the three texts, and
`wasmdroid-relay -licenses` prints them.
