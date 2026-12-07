# Running INVOXEL locally

Three services: a PostgreSQL database, the Node backend, and the Vite frontend.
You can containerise any combination of them.

---

## The short version

```bash
git clone <your fork> invoxel && cd invoxel
bash scripts/dev-setup.sh        # postgres + node_modules + migrations, idempotent

cd backend  && npm start         # http://localhost:3001
cd frontend && npm run dev       # http://localhost:5173
```

`scripts/dev-setup.sh` installs PostgreSQL if it is missing, starts it, creates
the role and database, installs dependencies in each workspace and applies
migrations. Re-running it is safe.

---

## Docker

**Use Docker for the database.** That is the part worth containerising:
PostgreSQL is fiddly to install by hand and its data does not always survive the
way you expect. The backend and frontend are plain Node, and `npm run dev` gives
you hot reload — worth more than container isolation while you are editing.

```bash
docker compose up -d postgres     # just the database
docker compose logs -f postgres
```

That leaves PostgreSQL on `127.0.0.1:5432` with the connection string already
in `backend/.env`:

```
DATABASE_URL=postgresql://invoxel:invoxel_dev@127.0.0.1:5432/invoxel
```

### Everything in containers

For a one-command setup, or to see it run without touching your machine:

```bash
cp backend/.env.example backend/.env   # fill in the secrets (see below)
docker compose --profile stack up --build
```

That starts all three. The `stack` profile exists so the two modes do not
fight — plain `docker compose up` starts only the database.

| Service | Port | Notes |
|---|---|---|
| `postgres` | 127.0.0.1:5432 | always on |
| `backend` | 3001 | runs `prisma migrate deploy` on start |
| `frontend` | 5173 | dev server, proxies `/api` to the backend |

Bound to localhost deliberately — the development password should not face a
network. Set `POSTGRES_PASSWORD` in the environment if you need it elsewhere.

### Stopping and resetting

```bash
docker compose --profile stack down      # stop everything
docker compose down -v                   # also delete the database volume
```

---

## Environment

Copy `backend/.env.example` to `backend/.env`. The values you must supply:

| Variable | What it is | How to get one |
|---|---|---|
| `RELAYER_KEY` | wallet that pays gas for gasless settlements | any testnet key with tQDAY |
| `BURNER_WRAPPING_KEY` | AES-256-GCM key protecting burner signing keys | `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"` |
| `BOT_TOKEN` | Telegram bot token | [@BotFather](https://t.me/BotFather) |

`BURNER_WRAPPING_KEY` is generated once and **never rotated** — rotating it
invalidates every stored burner signing key.

Optional on the frontend (`frontend/.env`):

| Variable | What it is |
|---|---|
| `VITE_WALLETCONNECT_PROJECT_ID` | enables WalletConnect QR. Without it the app runs with injected wallets (MetaMask, Rabby) only. Free at [cloud.reown.com](https://cloud.reown.com). |
| `VITE_API_URL` | leave empty in dev — Vite proxies `/api`. Set only if the API is on another origin. |

---

## The contracts

The frontend and backend consume generated ABIs from `src/contracts/`, produced
by the contract workspace. If they are missing:

```bash
cd contract
npm install
npm run export        # writes ABIs + addresses to frontend/ and backend/
```

To deploy yourself you need a funded Aevum wallet:

```bash
echo "DEPLOYER_KEY=0x..." >> .env
npm run verify:chain      # read-only preflight — costs nothing
npm run deploy:aevum      # deploys, then re-exports to both apps
```

`deploy:aevum` regenerates the ABIs for both the frontend and the backend from
one source, so an ABI change cannot land in one and not the other.

---

## Verifying the setup

```bash
curl localhost:3001/api/health     # database, chain, indexer, relayer, bot
cd backend && node scripts/test-mcp.js
cd frontend && npm run test:pages
```

`/api/health` returns 503 rather than 200 when the indexer is far behind or the
relayer is out of gas — those are the failures that actually happen, and a
shallow health check would hide both.

---

## Troubleshooting

**`@prisma/client` did not initialise.** Run `npm run db:generate` in `backend`.
The Docker build does this for you.

**Migrations fail on start.** The database exists but the schema does not match.
`npm run db:deploy` applies pending migrations; `npm run db:reset` drops and
recreates (destructive).

**The app loads but shows no data.** Check `/api/health` — most likely the
backend is not running, or the indexer is still backfilling on first run.

**`Invalid signature` from the dashboard.** You are on a build before the
address-canonicalisation fix. Pull latest.

**Solidity compiles locally but fails on Aevum.** The chain runs Shanghai and
local tooling defaults to Cancun. `npm test` in `contract/` runs an opcode check
that catches this before you deploy.
