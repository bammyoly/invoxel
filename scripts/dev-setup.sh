#!/usr/bin/env bash
# Bring a fresh sandbox back to a working dev environment.
#
#   bash scripts/dev-setup.sh
#
# Installs PostgreSQL if missing, starts it, ensures the role and database
# exist, restores node_modules in each workspace, and applies migrations.
# Safe to re-run: every step is idempotent.
#
# Needed because node_modules and apt packages do not survive a sandbox
# restart, while source and the Postgres data directory may or may not.
set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DB_USER=invoxel
DB_PASS=invoxel_dev
DB_NAME=invoxel

say() { printf '\n\033[36m── %s\033[0m\n' "$1"; }

say "PostgreSQL"
if ! command -v pg_ctlcluster >/dev/null 2>&1; then
  echo "   installing…"
  sudo -n apt-get update -q >/dev/null 2>&1
  sudo -n apt-get install -y -q postgresql >/dev/null 2>&1
fi

PGVER="$(ls /usr/lib/postgresql 2>/dev/null | sort -n | tail -1)"
if [ -z "$PGVER" ]; then
  echo "   FAILED to install postgresql" >&2
  exit 1
fi
echo "   version $PGVER"

sudo -n pg_ctlcluster "$PGVER" main start >/dev/null 2>&1
for _ in $(seq 1 15); do
  sudo -n -u postgres psql -tAc 'SELECT 1' >/dev/null 2>&1 && break
  sleep 1
done

if ! sudo -n -u postgres psql -tAc 'SELECT 1' >/dev/null 2>&1; then
  echo "   FAILED to start postgres" >&2
  exit 1
fi
echo "   running"

say "Role and database"
sudo -n -u postgres psql -tAc "SELECT 1 FROM pg_roles WHERE rolname='$DB_USER'" | grep -q 1 \
  || sudo -n -u postgres psql -q -c "CREATE ROLE $DB_USER WITH LOGIN PASSWORD '$DB_PASS' CREATEDB;"
sudo -n -u postgres psql -tAc "SELECT 1 FROM pg_database WHERE datname='$DB_NAME'" | grep -q 1 \
  || sudo -n -u postgres psql -q -c "CREATE DATABASE $DB_NAME OWNER $DB_USER;"
echo "   $DB_USER@$DB_NAME ready"

say "Dependencies"
for pkg in contract backend frontend; do
  if [ -d "$ROOT/$pkg/node_modules" ]; then
    echo "   $pkg: present"
  else
    printf '   %s: installing… ' "$pkg"
    (cd "$ROOT/$pkg" && npm install --no-audit --no-fund >/dev/null 2>&1) && echo "done" || echo "FAILED"
  fi
done

say "Database schema"
(cd "$ROOT/backend" && npx prisma migrate deploy 2>&1 | tail -2)
(cd "$ROOT/backend" && npx prisma generate >/dev/null 2>&1) && echo "   client generated"

say "Ready"
cat <<'EOF'
   backend   cd backend  && npm start     → http://localhost:3001
   frontend  cd frontend && npm run dev   → http://localhost:5173
EOF
