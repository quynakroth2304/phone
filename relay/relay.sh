#!/bin/sh
# SPDX-License-Identifier: MIT
# Copyright (C) 2026 Aditya Salunkhe
# wasmdroid's local relay, for macOS and Linux. It fetches wasmdroid-relay, one small open-source program (a Wisp
# server, MIT: https://github.com/Aditya1404Sal/wasmdroid/tree/main/relay), into a folder of its own, checks its
# SHA-256 and runs it on this computer only (127.0.0.1), so the phone on wasmdroid.dev reaches the internet through
# your own connection. The relay serves wasmdroid's page only, refuses connections to this computer, to the private
# addresses of your network and to other special ranges (the shared address space 100.64.0.0/10, multicast, reserved),
# carries UDP (the phone's DNS and QUIC), writes no log, and stops on Ctrl+C.
#
#   curl -fsSL https://wasmdroid.dev/relay.sh | sh
#
# Needs nothing but curl; no sudo, nothing outside its folder (delete the folder to remove it). Its only network use is
# the program's download from wasmdroid.dev when the folder does not hold it yet, and the program runs only if it has
# the SHA-256 written below.
# WASMDROID_RELAY_DIR: its folder (default ~/.wasmdroid-relay). WASMDROID_RELAY_PORT: its port (default 6001).
# WASMDROID_RELAY_ORIGIN: the one page origin it serves (default https://wasmdroid.dev).

PORT=${WASMDROID_RELAY_PORT:-6001}
ORIGIN=${WASMDROID_RELAY_ORIGIN:-https://wasmdroid.dev}
FROM=https://wasmdroid.dev/relay

# Each system's program and its SHA-256: SHA256SUMS of relay/build.sh, as is (relay.ps1 holds the same lines).
SUMS='
e1bea805efdc71bdab1e967e75591868b10019605c03ca8ff691aad5b811127b  wasmdroid-relay-darwin-amd64
6dbb53ed72909f24342c855b79c265d7646656ae99e7dd9542e6774ab9c57374  wasmdroid-relay-darwin-arm64
73be036b5596892519670bc94082759454a2fbb1649a48bfd354edb9f5a86392  wasmdroid-relay-linux-amd64
8db5592ca7652697224f7befd9147e2fa4173e423d7a9e1ff9f26539c86fbd3d  wasmdroid-relay-linux-arm64
a98e56a82119ebb8741e00bf2051cce41e6370d7f5fa4e0858c52b1be6af6982  wasmdroid-relay-windows-amd64.exe
a98838640bd81454801fe7caed7a6cadb1c6eff3c9620ec8b837ec83f7c7e725  wasmdroid-relay-windows-arm64.exe
'

say() { printf '%s\n' "$*"; }
fail() { printf '%s\n' "$*" >&2; exit 1; }

# The SHA-256 SUMS gives a program.
pinned() {
	printf '%s\n' "$SUMS" | while read -r sum name; do
		if [ "$name" = "$1" ]; then
			printf '%s\n' "$sum"
		fi
	done
}

# A file's SHA-256, with the tool each system has; nothing for a missing file.
sha256() {
	[ -f "$1" ] || return 0
	if [ "$os" = Darwin ]; then
		set -- "$(shasum -a 256 <"$1")"
	else
		set -- "$(sha256sum <"$1")"
	fi
	printf '%s\n' "${1%% *}"
}

main() {
	case $PORT in
	'' | 0* | *[!0-9]* | ??????*) fail "WASMDROID_RELAY_PORT=$PORT: give a port number from 1 to 65535." ;;
	esac
	[ "$PORT" -le 65535 ] || fail "WASMDROID_RELAY_PORT=$PORT: give a port number from 1 to 65535."

	os=$(uname -s)
	arch=$(uname -m)
	case $os/$arch in
	Darwin/arm64) name=wasmdroid-relay-darwin-arm64 ;;
	Darwin/x86_64) name=wasmdroid-relay-darwin-amd64 ;;
	Linux/x86_64) name=wasmdroid-relay-linux-amd64 ;;
	Linux/aarch64 | Linux/arm64) name=wasmdroid-relay-linux-arm64 ;;
	*) fail "The relay runs on macOS and on Linux with a 64-bit Intel, AMD or ARM processor; this computer is $os $arch. On Windows, run in PowerShell: irm https://wasmdroid.dev/relay.ps1 | iex" ;;
	esac
	tool=sha256sum
	[ "$os" != Darwin ] || tool=shasum
	command -v "$tool" >/dev/null 2>&1 || fail "The relay's check needs $tool, which this computer does not have. Install it (on Linux it comes with coreutils or busybox), then run this script again."
	command -v curl >/dev/null 2>&1 || fail "The relay's download needs curl. Install it, then run this script again."

	sum=$(pinned "$name")
	[ -n "$sum" ] || fail "This script names no relay for $name."
	dir=${WASMDROID_RELAY_DIR:-$HOME/.wasmdroid-relay}
	relay=$dir/$name
	if [ "$(sha256 "$relay")" != "$sum" ]; then
		say "Fetching wasmdroid's relay into $dir..."
		mkdir -p "$dir" || fail "Could not make the folder $dir."
		rm -f "$relay.part"
		if ! curl -fsSL --proto '=https' -o "$relay.part" "$FROM/$name"; then
			rm -f "$relay.part"
			fail "The download of the relay failed (see above). Check your internet connection, then run this script again."
		fi
		if [ "$(sha256 "$relay.part")" != "$sum" ]; then
			rm -f "$relay.part"
			fail "The relay from $FROM/$name is not the program this script names (its SHA-256 differs), so it was deleted without running. Run this script again later."
		fi
		chmod 755 "$relay.part" && mv -f "$relay.part" "$relay" || fail "Could not put the relay into $dir."
	fi
	# The relay itself prints the link, and "The relay stopped." on Ctrl+C.
	exec "$relay" -port "$PORT" -origin "$ORIGIN" </dev/null
}

main "$@"
