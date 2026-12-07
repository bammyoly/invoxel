#!/usr/bin/env bash
#
# Put the backend behind a public HTTPS URL with ngrok, so Claude's connector
# can reach it.
#
#   bash scripts/tunnel.sh              start a tunnel to the backend
#   bash scripts/tunnel.sh status       show the current public URL
#   bash scripts/tunnel.sh stop         stop the tunnel and clear the URL
#
# Claude's remote MCP connectors require https:// — localhost is not enough.
# ngrok gives you a real certificate and forwards to whatever is listening
# locally, which is the shortest path to a working demo.
#
# The free tier URL changes on every start, so this writes it into backend/.env
# for you. Run it again after a restart and the config follows along.
set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

PORT="${TUNNEL_PORT:-3001}"
PIDFILE="$ROOT/.ngrok.pid"
LOGFILE="$ROOT/.ngrok.log"
API="http://127.0.0.1:4040/api/tunnels"

say()  { printf '\n\033[36m── %s\033[0m\n' "$1"; }
note() { printf '   %s\n' "$1"; }
warn() { printf '   \033[33m%s\033[0m\n' "$1"; }
fail() { printf '   \033[31m%s\033[0m\n' "$1" >&2; exit 1; }

# The public URL is whatever ngrok reports, not what we guess.
public_url() {
  curl -s --max-time 3 "$API" 2>/dev/null \
    | grep -oE '"public_url":"https://[^"]+' | head -1 | cut -d'"' -f4
}

current_url() {
  grep -E '^MCP_BASE_URL=' backend/.env 2>/dev/null | cut -d= -f2- | tr -d '"'
}

case "${1:-start}" in

  status)
    url="$(public_url)"
    if [ -n "$url" ]; then
      say "Tunnel is up"
      note "$url"
    else
      say "No tunnel running"
    fi
    cfg="$(current_url)"
    [ -n "$cfg" ] && note "configured in backend/.env: $cfg"
    exit 0
    ;;

  stop)
    if [ -f "$PIDFILE" ]; then
      kill "$(cat "$PIDFILE")" 2>/dev/null
      rm -f "$PIDFILE"
      note "ngrok stopped"
    else
      note "no tunnel was running"
    fi
    # Clearing the URL matters: a stale one points Claude at nothing.
    sed -i.bak '/^MCP_BASE_URL=/d;/^API_PUBLIC_URL=/d' backend/.env 2>/dev/null && rm -f backend/.env.bak
    note "cleared MCP_BASE_URL and API_PUBLIC_URL from backend/.env"
    exit 0
    ;;

  start) ;;
  *) echo "usage: $0 [start|status|stop]"; exit 1 ;;
esac

# ── Preflight ────────────────────────────────────────────────────────────────
say "Preflight"

command -v ngrok >/dev/null 2>&1 \
  || fail "ngrok is not installed. https://ngrok.com/download"
note "ngrok $(ngrok --version 2>/dev/null | head -1 | grep -oE '[0-9]+\.[0-9]+\.[0-9]+' || echo 'installed')"

# An authtoken that has not been added makes ngrok start and then die
# unhelpfully on the first request. Check for it up front.
if ! ngrok config check >/dev/null 2>&1; then
  if [ ! -f "$HOME/.config/ngrok/ngrok.yml" ] && [ ! -f "$HOME/.ngrok2/ngrok.yml" ]; then
    warn "no ngrok config found — if you have not run 'ngrok authtoken …' do that first"
  fi
fi

# The tunnel is useless unless something is listening behind it.
if command -v ss >/dev/null 2>&1; then
  if ss -ltn 2>/dev/null | grep -q ":${PORT} "; then
    note "port ${PORT} is listening — good"
  else
    warn "nothing is listening on ${PORT}. Start the backend first:"
    warn "  cd backend && npm run dev"
    warn "continuing anyway, so the tunnel is ready when it comes up"
  fi
fi

# ── Start ────────────────────────────────────────────────────────────────────
say "Starting tunnel to 127.0.0.1:${PORT}"

if [ -f "$PIDFILE" ] && kill -0 "$(cat "$PIDFILE")" 2>/dev/null; then
  warn "a tunnel is already running (pid $(cat "$PIDFILE")) — stopping it first"
  kill "$(cat "$PIDFILE")" 2>/dev/null
  sleep 1
fi

nohup ngrok http "$PORT" --log=stdout >"$LOGFILE" 2>&1 &
echo $! > "$PIDFILE"
note "ngrok pid $(cat "$PIDFILE") · logs at .ngrok.log"

# ngrok needs a moment to report its URL; poll rather than sleep blindly.
say "Waiting for the public URL"
url=""
for _ in $(seq 1 20); do
  url="$(public_url)"
  [ -n "$url" ] && break
  sleep 1
done

[ -n "$url" ] || {
  tail -5 "$LOGFILE" | sed 's/^/   /'
  fail "could not read a public URL from ngrok. Check .ngrok.log above."
}

note "$url"

# ── Write it where the app reads it ──────────────────────────────────────────
say "Configuring backend/.env"

[ -f backend/.env ] || cp backend/.env.example backend/.env

sed -i.bak '/^MCP_BASE_URL=/d;/^API_PUBLIC_URL=/d' backend/.env 2>/dev/null && rm -f backend/.env.bak
cat >> backend/.env <<EOF

# Written by scripts/tunnel.sh — the public HTTPS address Claude connects to.
# Re-run the script after a restart; the free tier URL changes each time.
MCP_BASE_URL=$url
API_PUBLIC_URL=$url
EOF
note "MCP_BASE_URL=$url"
note "API_PUBLIC_URL=$url"

cat <<EOF

   ─────────────────────────────────────────────────────────────
   Your backend is now reachable at:

     $url

   Next steps:
     1. Restart the backend so it picks up the new URL:
          cd backend && npm run dev

     2. Open the app → Tools → Claude → Generate connector link

     3. Paste that link into Claude's custom connector settings

   Note for the free tier: ngrok shows an interstitial page to *browsers*.
   The connector talks to the API directly and is unaffected.

   Stop the tunnel later with:  bash scripts/tunnel.sh stop
   ─────────────────────────────────────────────────────────────
EOF
