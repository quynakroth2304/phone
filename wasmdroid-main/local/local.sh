#!/bin/bash
# The local wasmdroid site on 127.0.0.1:$PORT (default 8497): up | down | status. STOP=1 local.sh up: the daily-stop answer.
set -u
S="$(cd "$(dirname "$0")/.." && pwd)"
PIDF="$S/logs/serve-local.pid"
LOG="$S/logs/serve-local.log"
PORT=${PORT:-8497}
export PORT
mkdir -p "$S/logs"

running() {
	[ -f "$PIDF" ] || return 1
	local pid; pid=$(cat "$PIDF")
	[ -n "$pid" ] && ps -p "$pid" -o command= 2>/dev/null | grep -q "serve-local.mjs"
}

case "${1:-}" in
up)
	if running; then echo "already up (pid $(cat "$PIDF")) on 127.0.0.1:$PORT"; exit 0; fi
	cd "$S/local" || exit 1
	nohup node serve-local.mjs >"$LOG" 2>&1 &
	echo $! >"$PIDF"
	for _ in 1 2 3 4 5 6 7 8 9 10; do
		sleep 0.3
		grep -q "serve-local on" "$LOG" 2>/dev/null && { echo "up (pid $(cat "$PIDF")) on 127.0.0.1:$PORT"; exit 0; }
		running || break
	done
	echo "did not start; see $LOG" >&2; cat "$LOG" >&2; rm -f "$PIDF"; exit 1
	;;
down)
	if running; then kill "$(cat "$PIDF")"; echo "down"; else echo "not running"; fi
	rm -f "$PIDF"
	;;
status)
	if running; then
		echo "up (pid $(cat "$PIDF")) on 127.0.0.1:$PORT"
		curl -s -o /dev/null -w "HEAD /lineage/set.json -> %{http_code}\n" -I "http://127.0.0.1:$PORT/lineage/set.json"
	else echo "down"; fi
	;;
*) echo "usage: $0 up|down|status" >&2; exit 2 ;;
esac
