#!/bin/bash
# Puts the Worker's secrets through stdin (never printed): TURNSTILE_SECRET from ~/.config/wasmdroid/cloudflare.env,
# COOKIE_KEY = 32 fresh random bytes as hex (kept nowhere else: losing it only means everyone signs in again), and
# WISP_KEY (the key the Wisp server's Caddy checks) from the one-line file WISP_KEY_FILE, when that is set.
#   [WISP_KEY_FILE=<file>] secrets.sh <wrangler config, e.g. wrangler.jsonc>
set -euo pipefail
cfg=${1:?config}
D=$(cd "$(dirname "$0")" && pwd)
F=$HOME/.config/wasmdroid/cloudflare.env
grep -q '^TURNSTILE_SECRET=.' "$F" || { echo "secrets.sh: no TURNSTILE_SECRET line in the env file" >&2; exit 1; }
sed -n 's/^TURNSTILE_SECRET=//p' "$F" | head -1 | tr -d '[:space:]' | "$D/wr.sh" secret put TURNSTILE_SECRET --config "$cfg" >/dev/null
openssl rand -hex 32 | tr -d '\n' | "$D/wr.sh" secret put COOKIE_KEY --config "$cfg" >/dev/null
echo "secrets.sh: TURNSTILE_SECRET and COOKIE_KEY set for $cfg"
if [ -n "${WISP_KEY_FILE:-}" ]; then
	[ "$(tr -d '[:space:]' < "$WISP_KEY_FILE" | wc -c)" -ge 32 ] || { echo "secrets.sh: the key in WISP_KEY_FILE is shorter than 32 characters" >&2; exit 1; }
	tr -d '[:space:]' < "$WISP_KEY_FILE" | "$D/wr.sh" secret put WISP_KEY --config "$cfg" >/dev/null
	echo "secrets.sh: WISP_KEY set for $cfg"
else
	echo "secrets.sh: no WISP_KEY_FILE: WISP_KEY not set (the Worker answers /wisp/ with 503; the phone has no internet)"
fi
