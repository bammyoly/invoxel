#!/usr/bin/env bash
#
# Start INVOXEL in Docker on this machine.
#
#   bash scripts/docker-up.sh              database only — the default
#   bash scripts/docker-up.sh stack        full stack in containers
#   bash scripts/docker-up.sh status       what is running, and is it healthy
#   bash scripts/docker-up.sh logs         follow the API
#   bash scripts/docker-up.sh down         stop everything (database is kept)
#   bash scripts/docker-up.sh reset        stop AND delete the database volume
#
# ── Why database-only is the default ──────────────────────────────────────────
#
# The `stack` mode builds a *snapshot* of the code into an image. Editing a file
# on the host then changes nothing the containers are running, which looks
# exactly like "my changes stopped showing up" — and the ports those containers
# hold (3001, 5173) are the same ones the dev servers want, so a later
# `npm run dev` silently loses the race.
#
# While you are developing, you want the database in Docker and the app on the
# host, where `npm run dev` gives you hot reload against the code in the folder
# you are editing. So that is the default, and `stack` has to be asked for by
# name.
set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

COMPOSE="docker compose"
API_URL="http://127.0.0.1:3001"
WEB_URL="http://127.0.0.1:5173"

say()  { printf '\n\033[36m── %s\033[0m\n' "$1"; }
note() { printf '   %s\n' "$1"; }
warn() { printf '   \033[33m%s\033[0m\n' "$1"; }
fail() { printf '   \033[31m%s\033[0m\n' "$1" >&2; exit 1; }

# ── Port inspection ──────────────────────────────────────────────────────────

# Who is holding a port? Prints "free" or a short description of the holder.
port_holder() {
  local port="$1"

  if command -v ss >/dev/null 2>&1; then
    local line
    line="$(ss -ltnp 2>/dev/null | grep ":${port} " | head -1)"
    if [ -z "$line" ]; then echo "free"; return; fi

    # Prefer the container name when it is one of ours, because "node" is not
    # actionable and "invoxel-api" is.
    if echo "$line" | grep -q 'docker-proxy'; then
      local cid
      cid="$(docker ps --filter "publish=${port}" --format '{{.Names}}' 2>/dev/null | head -1)"
      [ -n "$cid" ] && { echo "docker:${cid}"; return; }
    fi

    local pid
    pid="$(echo "$line" | grep -oE 'pid=[0-9]+' | head -1 | cut -d= -f2)"
    if [ -n "$pid" ]; then
      local cmd
      cmd="$(ps -o comm= -p "$pid" 2>/dev/null | xargs)"
      echo "pid ${pid} (${cmd})"
    else
      echo "another process"
    fi
    return
  fi

  if command -v lsof >/dev/null 2>&1; then
    local line
    line="$(lsof -nP -iTCP:"${port}" -sTCP:LISTEN 2>/dev/null | tail -n +2 | head -1)"
    [ -z "$line" ] && { echo "free"; return; }
    echo "pid $(echo "$line" | awk '{print $2}') ($(echo "$line" | awk '{print $1}'))"
    return
  fi

  # Nothing to inspect with — report what we can.
  if (exec 3<>"/dev/tcp/127.0.0.1/${port}") 2>/dev/null; then
    exec 3>&-
    echo "something"
  else
    echo "free"
  fi
}

# Refuse to start when a port we need is spoken for. This is the failure that
# used to pass silently and cost a debugging session.
require_ports() {
  local conflicts=0
  for port in "$@"; do
    local holder
    holder="$(port_holder "$port")"
    if [ "$holder" = "free" ]; then
      note "port ${port}: free"
    else
      warn "port ${port}: in use by ${holder}"
      conflicts=$((conflicts + 1))
    fi
  done

  if [ "$conflicts" -gt 0 ]; then
    echo
    if [ "$conflicts" -eq "$#" ]; then
      fail "every port this mode needs is already taken.
       If the app is already running on the host, that is the setup you want —
       just use it, and run this script with no arguments to have only the
       database in Docker.

       If these are stale INVOXEL containers, clear them with:
         bash scripts/docker-up.sh down"
    else
      fail "some ports this mode needs are taken (see above).
       Stop the holders first, or run with no arguments for database-only mode."
    fi
  fi
}

# ── Subcommands ──────────────────────────────────────────────────────────────
case "${1:-up}" in

  status)
    $COMPOSE ps
    say "Health"
    if curl -s --max-time 6 "$API_URL/api/health" >/dev/null 2>&1; then
      curl -s --max-time 6 "$API_URL/api/health" | sed 's/,/,\n   /g' | head -10 | sed 's/^/   /'
    else
      note "the API is not answering on ${API_URL}"
    fi
    exit 0
    ;;

  logs)
    exec $COMPOSE logs -f backend
    ;;

  down)
    say "Stopping (the database volume is kept)"
    exec $COMPOSE --profile stack down
    ;;

  reset)
    say "Stopping and DELETING the database volume"
    printf '   This destroys all local invoice data. Type "yes" to continue: '
    read -r answer
    [ "$answer" = "yes" ] || { note 'aborted'; exit 1; }
    exec $COMPOSE --profile stack down -v
    ;;

  up | db) ;;
  stack) ;;
  *) echo "usage: $0 [up|db|stack|status|logs|down|reset]"; exit 1 ;;
esac

MODE="${1:-up}"
[ "$MODE" = "db" ] && MODE="up"

# ── Preflight ────────────────────────────────────────────────────────────────
say "Preflight"

command -v docker >/dev/null 2>&1 || fail "Docker is not installed. https://docs.docker.com/get-docker/"
$COMPOSE version >/dev/null 2>&1 || fail "Docker Compose v2 is required (it ships with Docker Desktop)."
docker info >/dev/null 2>&1 || fail "Docker daemon is not running. Start Docker Desktop and try again."
note "docker $(docker --version | grep -oE '[0-9]+\.[0-9]+' | head -1)"

if [ "$MODE" = "stack" ]; then
  say "Checking ports 3001, 5173, 5432"
  require_ports 3001 5173 5432
else
  say "Checking port 5432"
  require_ports 5432
fi

# ── Environment ──────────────────────────────────────────────────────────────
say "Environment"

if [ ! -f .env ]; then
  cp .env.example .env
  note "created .env from .env.example"
else
  note ".env exists"
fi

# backend/.env is the file the app actually reads — from source via dotenv, and
# in Docker via the service's env_file. An earlier version of this script wrote
# secrets to the root .env instead, where the running app never looked.
if [ ! -f backend/.env ]; then
  cp backend/.env.example backend/.env
  note "created backend/.env from backend/.env.example"
else
  note "backend/.env exists"
fi

# The wrapping key is the one value that is painful to replace later — if it is
# missing we generate it rather than letting the app start without one.
if ! grep -q '^BURNER_WRAPPING_KEY=..*' backend/.env; then
  generated="$(node -e "console.log(require('crypto').randomBytes(32).toString('base64'))" 2>/dev/null \
              || openssl rand -base64 32 | tr -d '\n')"
  if [ -n "$generated" ]; then
    sed -i.bak "s|^BURNER_WRAPPING_KEY=.*|BURNER_WRAPPING_KEY=$generated|" backend/.env && rm -f backend/.env.bak
    note "generated BURNER_WRAPPING_KEY into backend/.env — do not lose that file"
  else
    warn "could not generate BURNER_WRAPPING_KEY — set it in backend/.env"
  fi
else
  note "BURNER_WRAPPING_KEY already set in backend/.env"
fi

grep -q '^RELAYER_KEY=..*' backend/.env \
  || warn "RELAYER_KEY is empty — gasless payment will be unavailable"
grep -q '^BOT_TOKEN=..*' backend/.env \
  || warn "BOT_TOKEN is empty — Telegram will be disabled"

# ── Start ────────────────────────────────────────────────────────────────────
if [ "$MODE" = "stack" ]; then
  say "Building and starting the full stack"
  warn "this runs a SNAPSHOT of the code — edits on the host will not appear"
  warn "until you rebuild. For development, run with no arguments instead."
  $COMPOSE --profile stack up --build -d || fail "docker compose up failed"

  say "Waiting for the API"
  for _ in $(seq 1 40); do
    curl -s --max-time 3 "$API_URL/api/health" >/dev/null 2>&1 && break
    sleep 2
  done

  printf '\n'
  $COMPOSE --profile stack ps

  say "Health"
  health="$(curl -s --max-time 8 "$API_URL/api/health")"
  if [ -n "$health" ]; then
    echo "$health" | sed 's/,/,\n   /g' | head -10 | sed 's/^/   /'
  else
    warn "the API did not answer — check: $COMPOSE logs backend"
  fi

  cat <<'EOF'

   ─────────────────────────────────────────────────────────────
   API     http://localhost:3001/api/health
   Web     http://localhost:5173
   DB      127.0.0.1:5432  (user: invoxel)

   Run the app on the host instead?  bash scripts/docker-up.sh down
   ─────────────────────────────────────────────────────────────
EOF

else
  say "Starting PostgreSQL only"
  $COMPOSE up -d postgres || fail "could not start postgres"

  for _ in $(seq 1 20); do
    docker exec invoxel-db pg_isready -U invoxel -d invoxel >/dev/null 2>&1 && break
    sleep 1
  done

  printf '\n'
  $COMPOSE ps

  cat <<'EOF'

   ─────────────────────────────────────────────────────────────
   Database ready at 127.0.0.1:5432  (user: invoxel)

   Now run the app on the host — this is the mode with hot reload:
     cd backend  && npm run dev        http://localhost:3001
     cd frontend && npm run dev        http://localhost:5173

   Want everything in containers instead?
     bash scripts/docker-up.sh stack
   ─────────────────────────────────────────────────────────────
EOF
fi
