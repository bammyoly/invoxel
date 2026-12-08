#!/usr/bin/env bash
#
# Start INVOXEL in Docker on this machine.
#
#   bash scripts/docker-up.sh              database only (the default)
#   bash scripts/docker-up.sh stack        full stack in containers
#   bash scripts/docker-up.sh status       what is running, and is it healthy
#   bash scripts/docker-up.sh logs         follow the API logs (stack mode)
#   bash scripts/docker-up.sh down         stop everything (database is kept)
#   bash scripts/docker-up.sh reset        stop AND delete the database volume
#
# Why database only is the default
#
# The stack mode builds a snapshot of the code into an image. Editing a file on
# the host then changes nothing the containers are running, which looks exactly
# like "my changes stopped showing up". Those containers also hold ports 3001
# and 5173, the same ones the dev servers want, so a later npm run dev can end
# up talking to the wrong process.
#
# While you are developing, keep the database in Docker and run the app on the
# host, where npm run dev gives you hot reload against the folder you are
# editing. Stack mode has to be asked for by name.
set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

COMPOSE="docker compose"
API_URL="http://127.0.0.1:3001"
DB_CONTAINER="invoxel-db"

say()  { printf '\n\033[36m── %s\033[0m\n' "$1"; }
note() { printf '   %s\n' "$1"; }
warn() { printf '   \033[33m%s\033[0m\n' "$1"; }
fail() { printf '   \033[31m%s\033[0m\n' "$1" >&2; exit 1; }

# ── Port inspection ──────────────────────────────────────────────────────────

# Who is holding a port? Prints "free" or a short description of the holder.
# Docker is asked first, because it works the same on Windows, macOS and Linux
# and gives a container name, which is far more useful than "node" or a PID.
port_holder() {
  local port="$1"

  local name
  name="$(docker ps --filter "publish=${port}" --format '{{.Names}}' 2>/dev/null | head -1 | tr -d '\r')"
  if [ -n "$name" ]; then
    echo "docker:${name}"
    return
  fi

  if command -v ss >/dev/null 2>&1; then
    local line pid cmd
    line="$(ss -ltnp 2>/dev/null | grep ":${port} " | head -1)"
    if [ -z "$line" ]; then echo "free"; return; fi
    pid="$(echo "$line" | grep -oE 'pid=[0-9]+' | head -1 | cut -d= -f2)"
    if [ -n "$pid" ]; then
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
    if [ -z "$line" ]; then echo "free"; return; fi
    echo "pid $(echo "$line" | awk '{print $2}') ($(echo "$line" | awk '{print $1}'))"
    return
  fi

  # Git Bash on Windows has neither ss nor lsof, but it can reach netstat.
  if command -v netstat >/dev/null 2>&1; then
    local line pid cmd
    line="$(netstat -ano 2>/dev/null | tr -d '\r' | grep -i 'LISTENING' | grep -E "[:.]${port}[[:space:]]" | head -1)"
    if [ -z "$line" ]; then echo "free"; return; fi
    pid="$(echo "$line" | awk '{print $NF}')"
    cmd=""
    if command -v tasklist >/dev/null 2>&1; then
      cmd="$(MSYS_NO_PATHCONV=1 tasklist /FI "PID eq ${pid}" /NH 2>/dev/null | tr -d '\r' | awk 'NR==1{print $1}')"
    fi
    echo "pid ${pid} (${cmd:-unknown})"
    return
  fi

  # Nothing to inspect with, so probe the port directly.
  if (exec 3<>"/dev/tcp/127.0.0.1/${port}") 2>/dev/null; then
    exec 3>&-
    echo "something"
  else
    echo "free"
  fi
}

# Ports 3001 and 5173 held by our own app containers mean old code is being
# served. In database only mode these are removed for you, because the data
# lives in the volume and the containers can always be rebuilt.
clear_stale_stack() {
  local stale=0 port holder
  for port in 3001 5173; do
    holder="$(port_holder "$port")"
    case "$holder" in
      docker:invoxel-*)
        warn "port ${port}: held by ${holder#docker:}, a snapshot of old code"
        stale=1
        ;;
    esac
  done

  if [ "$stale" -eq 1 ]; then
    note "removing the app containers (the database and its data are kept)"
    $COMPOSE --profile stack rm -sf frontend backend >/dev/null 2>&1 \
      || fail "could not remove the app containers. Run: bash scripts/docker-up.sh down"
    note "done. Ports 3001 and 5173 are now free for npm run dev"
  else
    note "ports 3001 and 5173: no stale containers"
  fi
}

# Refuse to start when a port we need is taken by something unexpected. The
# INVOXEL database container is allowed to hold 5432, so running the script
# twice, or switching to stack mode, does not trip over itself.
require_ports() {
  local conflicts=0 port holder
  for port in "$@"; do
    holder="$(port_holder "$port")"
    if [ "$holder" = "free" ]; then
      note "port ${port}: free"
    elif [ "$port" = "5432" ] && [ "$holder" = "docker:${DB_CONTAINER}" ]; then
      note "port 5432: held by the INVOXEL database, fine"
    else
      warn "port ${port}: in use by ${holder}"
      conflicts=$((conflicts + 1))
    fi
  done

  if [ "$conflicts" -gt 0 ]; then
    echo
    fail "some ports this mode needs are taken (see above).
       If port 5432 is held by a Windows PostgreSQL service, stop that service
       or map the container to another port such as 5433:5432 and update
       DATABASE_URL to match.
       If INVOXEL containers are holding them, run: bash scripts/docker-up.sh down"
  fi
}

# ── Subcommands ──────────────────────────────────────────────────────────────
case "${1:-up}" in

  status)
    say "Containers"
    $COMPOSE --profile stack ps
    say "Health"
    if curl -s --max-time 6 "$API_URL/api/health" >/dev/null 2>&1; then
      curl -s --max-time 6 "$API_URL/api/health" | sed 's/,/,\n   /g' | head -10 | sed 's/^/   /'
    else
      note "nothing is answering on ${API_URL}"
      note "if you run the backend on the host, start it with: cd backend && npm run dev"
    fi
    exit 0
    ;;

  logs)
    if docker ps --format '{{.Names}}' 2>/dev/null | tr -d '\r' | grep -qx 'invoxel-api'; then
      exec $COMPOSE --profile stack logs -f backend
    fi
    note "there is no backend container running."
    note "when the app runs on the host, its logs are in the terminal where you started it."
    exit 0
    ;;

  down)
    say "Stopping everything (the database volume is kept)"
    exec $COMPOSE --profile stack down
    ;;

  reset)
    say "Stopping and DELETING the database volume"
    printf '   This destroys all local invoice data. Type "yes" to continue: '
    read -r answer
    [ "$answer" = "yes" ] || { note 'aborted'; exit 1; }
    exec $COMPOSE --profile stack down -v
    ;;

  up | db | stack) ;;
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
  say "Checking for stale app containers"
  clear_stale_stack

  say "Checking port 5432"
  require_ports 5432
fi

# ── Environment ──────────────────────────────────────────────────────────────
say "Environment"

if [ ! -f .env ]; then
  if [ -f .env.example ]; then
    cp .env.example .env
    note "created .env from .env.example"
  else
    note "no root .env.example found, skipping the root .env"
  fi
else
  note ".env exists"
fi

# backend/.env is the file the app actually reads: from source through dotenv,
# and in Docker through the service's env_file.
if [ ! -f backend/.env ]; then
  [ -f backend/.env.example ] || fail "backend/.env.example is missing, cannot create backend/.env"
  cp backend/.env.example backend/.env
  note "created backend/.env from backend/.env.example"
else
  note "backend/.env exists"
fi

# The wrapping key is the one value that is painful to replace later. If it is
# missing we generate it rather than letting the app start without one.
if ! grep -q '^BURNER_WRAPPING_KEY=..*' backend/.env; then
  generated="$(node -e "console.log(require('crypto').randomBytes(32).toString('base64'))" 2>/dev/null \
              || openssl rand -base64 32 | tr -d '\n')"
  generated="$(printf '%s' "$generated" | tr -d '\r\n')"
  if [ -n "$generated" ]; then
    sed -i.bak "s|^BURNER_WRAPPING_KEY=.*|BURNER_WRAPPING_KEY=$generated|" backend/.env && rm -f backend/.env.bak
    note "generated BURNER_WRAPPING_KEY into backend/.env (do not lose that file)"
  else
    warn "could not generate BURNER_WRAPPING_KEY, set it in backend/.env"
  fi
else
  note "BURNER_WRAPPING_KEY already set in backend/.env"
fi

grep -q '^RELAYER_KEY=..*' backend/.env \
  || warn "RELAYER_KEY is empty, gasless payment will be unavailable"
grep -q '^BOT_TOKEN=..*' backend/.env \
  || warn "BOT_TOKEN is empty, Telegram will be disabled"

# The most common first run failure: the placeholder URL from .env.example.
DB_URL_PLACEHOLDER=0
if grep -q 'USER:PASSWORD' backend/.env; then
  DB_URL_PLACEHOLDER=1
  warn "DATABASE_URL in backend/.env still has the USER:PASSWORD placeholder"
fi

# A backend without a dev script has no hot reload, which brings back the
# "my edits are not showing" symptom.
if [ -f backend/package.json ] && ! grep -q '"dev"' backend/package.json; then
  warn "backend/package.json has no dev script. Add this under scripts:"
  warn '  "dev": "node --watch src/index.js"'
fi

# ── Start ────────────────────────────────────────────────────────────────────
if [ "$MODE" = "stack" ]; then
  say "Building and starting the full stack"
  warn "this runs a SNAPSHOT of the code, so edits on the host will not appear"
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
    warn "the API did not answer, check: $COMPOSE logs backend"
  fi

  cat <<'EOF'

   ─────────────────────────────────────────────────────────────
   API     http://localhost:3001/api/health
   Web     http://localhost:5173
   DB      127.0.0.1:5432  (user: invoxel)

   Back to development mode (hot reload)?
     bash scripts/docker-up.sh down
     bash scripts/docker-up.sh
   ─────────────────────────────────────────────────────────────
EOF

else
  say "Starting PostgreSQL only"
  $COMPOSE up -d postgres || fail "could not start postgres"

  for _ in $(seq 1 20); do
    docker exec "$DB_CONTAINER" pg_isready -U invoxel -d invoxel >/dev/null 2>&1 && break
    sleep 1
  done

  printf '\n'
  $COMPOSE ps

  # If the URL is still a placeholder, build the real one from the container
  # itself so nobody has to dig through docker-compose.yml.
  if [ "$DB_URL_PLACEHOLDER" -eq 1 ]; then
    db_user="$(docker exec "$DB_CONTAINER" printenv POSTGRES_USER 2>/dev/null | tr -d '\r\n')"
    db_pass="$(docker exec "$DB_CONTAINER" printenv POSTGRES_PASSWORD 2>/dev/null | tr -d '\r\n')"
    db_name="$(docker exec "$DB_CONTAINER" printenv POSTGRES_DB 2>/dev/null | tr -d '\r\n')"
    if [ -n "$db_user" ] && [ -n "$db_pass" ] && [ -n "$db_name" ]; then
      printf '\n'
      warn "Put this line in backend/.env (URL encode the password if it has @ # or /):"
      note "DATABASE_URL=postgresql://${db_user}:${db_pass}@127.0.0.1:5432/${db_name}"
    fi
  fi

  cat <<'EOF'

   ─────────────────────────────────────────────────────────────
   Database ready at 127.0.0.1:5432  (user: invoxel)

   Now run the app on the host. This is the mode with hot reload:
     cd backend  && npx prisma migrate deploy && npm run dev
     cd frontend && npm run dev

   Backend   http://localhost:3001
   Frontend  http://localhost:5173

   Want everything in containers instead?
     bash scripts/docker-up.sh stack
   ─────────────────────────────────────────────────────────────
EOF
fi