#!/bin/sh
# SPDX-License-Identifier: MIT
# Copyright (C) 2026 Aditya Salunkhe
# Builds wasmdroid-relay for every system relay.sh and relay.ps1 fetch it for, into OUT (outside this repository), and
# writes OUT/SHA256SUMS, the lines both scripts pin. The build is reproducible: the same source and the same Go give the
# same bytes (no cgo, no paths, no build id, no version-control stamp, fixed CPU levels).
#
#   relay/build.sh OUT
set -eu

[ $# -eq 1 ] || { echo "usage: relay/build.sh OUT" >&2; exit 2; }
here=$(cd "$(dirname "$0")" && pwd)
repo=$(cd "$here/.." && pwd)
case $1 in
/*) out=$1 ;;
*) out=$PWD/$1 ;;
esac
case $out/ in
"$repo"/*) echo "build.sh: OUT must be outside the repository ($repo)" >&2; exit 2 ;;
esac
mkdir -p "$out"
out=$(cd "$out" && pwd)

cd "$here"
# The Go the pinned programs were built with: another Go makes other bytes.
export GOTOOLCHAIN=go1.26.4 GOWORK=off GOFLAGS=-mod=readonly CGO_ENABLED=0 GOAMD64=v1 GOARM64=v8.0 GOEXPERIMENT=
names=
for target in darwin/amd64 darwin/arm64 linux/amd64 linux/arm64 windows/amd64 windows/arm64; do
	os=${target%/*} arch=${target#*/}
	name=wasmdroid-relay-$os-$arch
	[ "$os" != windows ] || name=$name.exe
	GOOS=$os GOARCH=$arch go build -trimpath -buildvcs=false -ldflags '-s -w -buildid=' -o "$out/$name" .
	names="$names $name"
done

cd "$out"
sum=sha256sum
command -v sha256sum >/dev/null 2>&1 || sum='shasum -a 256'
# The names have no spaces.
$sum $names >SHA256SUMS
cat SHA256SUMS
