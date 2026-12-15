#!/bin/bash
# Runs wrangler from ./worker with the token and account id of ~/.config/wasmdroid/cloudflare.env (never printed).
#   wr.sh <wrangler args...>
set -euo pipefail
F=$HOME/.config/wasmdroid/cloudflare.env
val() { sed -n "s/^$1=//p" "$F" | head -1 | tr -d '[:space:]'; }
CLOUDFLARE_API_TOKEN=$(val CLOUDFLARE_API_TOKEN) CLOUDFLARE_ACCOUNT_ID=$(val CLOUDFLARE_ACCOUNT_ID)
export CLOUDFLARE_API_TOKEN CLOUDFLARE_ACCOUNT_ID WRANGLER_SEND_METRICS=false
# WRANGLER_BIN: the wrangler executable (default: wrangler on PATH).
cd "$(dirname "$0")/../worker"
exec "${WRANGLER_BIN:-wrangler}" "$@"
