# INVOXEL

**Invoices that settle themselves.**

Stablecoin invoicing on the **QDay Aevum testnet** (chain 44005). Issue a single
or itemized invoice in tUSD8, send one link, and your client pays it — including
**without holding the gas token at all**.

Then let an agent do the work: a **burner wallet** signs for you server-side,
inside spending limits you set, reachable from **Claude over MCP** and from
**Telegram**.

Built for **Aevum Builder Challenge #1**.

---

## The problem

Sending stablecoins is easy. Getting *paid* is not.

| The friction | What it costs you |
|---|---|
| **The step before the payment** | A new client must buy a different token just to cover the network fee. Most give up there — not at the price, at the setup. |
| **The two-step** | Approve, then pay. Two wallet popups for one payment, and an allowance left open that nobody revokes. |
| **No reconciliation** | A block explorer says a transfer happened. It does not say it settled invoice 42, or which of four lines it closed. |
| **No ceiling for software** | Give an integration a signing key and it can do anything you can. Most are one leaked credential from an unbounded drain. |

INVOXEL removes all four.

---

## How an invoice settles

| Rail | Payer signs | Payer transactions | Payer pays gas | Allowance left open |
|---|---|---|---|---|
| **Gasless** (EIP-3009) | 1 | 0 | **No** | none |
| **Permit** (EIP-2612) | 1 | 1 | **No** | none |
| **Direct** (ERC-20) | 0 | 2 | Yes | possible |

On the two signature rails the payer **needs no tQDAY at all**. They sign typed
data off-chain; a relayer submits the transaction and covers the gas. tUSD8
recovers the signer and reverts unless it is the invoice recipient — so a relayer
can submit, but cannot redirect, re-price or replay.

Itemized invoices settle line by line. One invoice can use all three rails at
once and report which item used which. When the last line clears the invoice
closes itself; past its deadline it reports as expired with no transaction at all.

> **One asymmetry worth knowing.** Gasless applies to *paying*. Recording an
> invoice is a write to the chain, so the **issuer** (or their burner) needs a
> small amount of tQDAY to create one. Agents inherit that: they can pay
> gaslessly, but issuing costs the burner gas.

---

## Architecture

Four moving parts, three of which run continuously.

```
   ┌──────────────┐        ┌──────────────────────────────────────────┐
   │   Browser    │  https │   Frontend · Vite + React + wagmi        │
   │  (wagmi /    ├───────▶│   hosted on Vercel                       │
   │  RainbowKit) │        │   SPA routing + /api proxy in vercel.json │
   └──────┬───────┘        └───────────────────┬──────────────────────┘
          │ wallet signature                   │ /api/*
          │ (proofs, EIP-712)                  ▼
          │                    ┌──────────────────────────────────────────┐
          │                    │   Backend · Node 22 + Express            │
          │                    │   hosted on Render (free tier)           │
          │                    │                                          │
          │                    │   api/       REST surface                │
          │                    │   chain/     viem clients + indexer  ◀───┼── polls
          │                    │   relayer/   submits gasless payments    │
          │                    │   bot/       Telegram long-poller        │
          │                    │   mcp/       Claude server + OAuth 2.1   │
          │                    └───────┬──────────────────────┬───────────┘
          │                            │ Prisma               │
          │                            ▼                      ▼
          │                    ┌───────────────┐     ┌──────────────────┐
          │                    │  PostgreSQL   │     │  Aevum testnet   │
          │                    │  (Supabase)   │     │  chain 44005     │
          │                    └───────────────┘     └────────┬─────────┘
          │                                                   │
          └─────────────── signs / submits ───────────────────┘
                                     ▲
                        ┌────────────┴───────────┐
                        │  Claude (MCP) · Telegram │
                        └────────────────────────┘
```

**What runs continuously** — and why the backend cannot be serverless:

| Service | Why it needs a live process |
|---|---|
| Telegram bot | long-polls `getUpdates`; a function that exits stops receiving |
| Chain indexer | polls the RPC on an interval |
| MCP sessions | held in memory (`src/mcp/http.js`) |
| Relayer | submits payer signatures on demand |

Supabase does not host Node.js applications (its compute is Deno Edge
Functions), and Vercel functions are ephemeral. So the split is **Vercel for the
web app, Supabase for the database, Render for the API** — the normal production
shape, not a workaround.

### Data flow

1. **Issue** — the issuer's wallet (or their burner) calls `createSingleInvoice`
   / `createMultiInvoice`. The creation event carries the invoice id.
2. **Index** — the polling indexer reads `SingleInvoiceCreated`,
   `MultiInvoiceCreated` and `InvoicePaid` in 900-block chunks (the chain caps
   `eth_getLogs` at 1000) and upserts into PostgreSQL.
3. **Share** — the app serves `/app/pay/<id>` with a QR code. No account needed
   to open it.
4. **Settle** — the payer signs; the relayer submits; the indexer reflects it.
   Both the API and the indexer write through one shared `upsertInvoice`, so the
   creator sees their own invoice immediately without waiting on a poll.

---

## File structure

```
invoxel/
├── contract/                    Hardhat · Solidity 0.8.24 · Shanghai EVM
│   ├── contracts/
│   │   ├── InvoiceRouter.sol    invoice lifecycle, 3 rails, per-line accounting
│   │   ├── interfaces/ITUSD8.sol  ERC-20 + EIP-2612 + EIP-3009
│   │   └── mocks/MockUSD8.sol   local-test token (never deployed)
│   ├── scripts/
│   │   ├── check-network.js     read-only preflight
│   │   ├── deploy.js            deploy + export ABIs to the frontend
│   │   ├── export-abi.js        ABIs + addresses → frontend/src/contracts
│   │   └── e2e-aevum.js         all three rails against live tUSD8
│   ├── tasks/check-shanghai.js  fails the build on any Cancun opcode
│   ├── test/InvoiceRouter.test.js   47 tests
│   └── deployments/             44005.json · e2e-44005.json
│
├── backend/                     Node 22 · Express · Prisma + PostgreSQL · viem
│   ├── src/
│   │   ├── index.js             server, CORS, logging, health
│   │   ├── config.js            zod-validated env; refuses a wrong CHAIN_ID
│   │   ├── api/                 invoices · dashboard · relay · burner · telegram · public · mcp
│   │   ├── chain/               viem clients, chunked logs, polling indexer
│   │   ├── relayer/             submits EIP-2612 / EIP-3009 for payers
│   │   ├── bot/                 Telegram bot, 14 commands, notifier
│   │   ├── mcp/                 MCP server, OAuth 2.1, stdio + streamable HTTP
│   │   └── lib/                 burnerCrypto · burnerSigner · apiKeyAuth · walletAuth · invoiceStore
│   ├── prisma/
│   │   ├── schema.prisma        10 models
│   │   └── migrations/          4 — schema, wallet proof, Telegram key, OAuth
│   ├── scripts/                 7 test suites + recover-burner.js
│   └── Dockerfile               migrate && start
│
├── frontend/                    Vite · React 18 · wagmi v2 · RainbowKit v2 · Tailwind v4
│   ├── src/
│   │   ├── pages/marketing/     Home · Docs · Protocol · Faq
│   │   ├── pages/app/           Dashboard · Invoices · Automation · Tools · Settings
│   │   ├── pages/               CreateInvoice · PayInvoice
│   │   ├── components/app/      AppShell · BurnerManager · Charts · QrCode · panels
│   │   ├── hooks/               useBurner · usePayInvoice · useInvoice · useActivity · useTelegram
│   │   ├── lib/                 api · auditPdf · burnerCrypto · walletProof · theme
│   │   └── contracts/           generated by export-abi — do not edit by hand
│   ├── vercel.json              SPA rewrites + /api proxy
│   └── scripts/                 test-pages.mjs · test-pdf.mjs
│
├── scripts/                     dev-setup.sh · docker-up.sh · tunnel.sh
├── docs/LOCAL_SETUP.md
├── docker-compose.yml
└── README.md
```

---

## The contract

| | |
|---|---|
| **InvoiceRouter** | [`0xf10e9DdFB2aE67604f230b7CE4A1A560268EDf79`](https://explorer-test.qday.info/address/0xf10e9DdFB2aE67604f230b7CE4A1A560268EDf79) |
| Deploy block | 4,547,739 |
| Deploy tx | [`0x96d0a1f1…c31ece`](https://explorer-test.qday.info/tx/0x96d0a1f15266f6ee6d1fa4f5751edfbbaa952e155f6fe5287817ae6c01c31ece) |
| Gas used | 2,527,751 |
| Deployer | `0x76233C3D6c4D1A715Acad5D83031E686b2a88349` |

**The deployer holds no admin power.** `InvoiceRouter` is not `Ownable` — there
is no owner, no pause switch and no upgrade path. It does one thing.

Funds pass through in the same transaction and never rest in the contract:
router residue after settlement is **0 tUSD8**.

The explorer's source verifier is not working yet, so verify by rebuilding:
`solc 0.8.24`, optimizer on at 200 runs, `viaIR`, `evmVersion: shanghai`,
OpenZeppelin pinned to 5.1.0.

### End-to-end proof, all three rails on live tUSD8

Run with `npm run e2e:aevum`; transcript in `contract/deployments/e2e-44005.json`.

| Rail | Invoice | Payer gas spent | Tx |
|---|---|---|---|
| **Gasless** (EIP-3009) | 0.25 tUSD8 | **0 tQDAY** | [`0x592d736d…583d5`](https://explorer-test.qday.info/tx/0x592d736d41ddf8926f2b1fceb0405ad401a858bdd838de8ff5ae8b26b80583d5) |
| **Permit** (EIP-2612) | 0.25 tUSD8 | **0 tQDAY** | [`0x8b44dc0d…bcb17`](https://explorer-test.qday.info/tx/0x8b44dc0db2706dbd3f5c8927fc77b8f5d0c52a240e4033edb666882b7edbcb17) |
| **Direct** (itemized, 2 lines) | 0.25 tUSD8 | payer's own | [`0xb02e0c6f…32240`](https://explorer-test.qday.info/tx/0xb02e0c6fab0061b34bb00fe18b712ebc856e571558ea4f34dba2d6753bd32240) |

The payer was generated fresh and funded with tUSD8 only. Its tQDAY balance was
asserted **exactly 0 before and after** both signature rails — the script aborts
otherwise. It was given gas only afterwards, so the direct rail could be
exercised as well.

---

## Backend and data

PostgreSQL through **Prisma**, ten models:

```
Invoice · InvoiceItem        the ledger
IndexerCursor                where the chain poll has got to
BurnerWallet                 the signing key, encrypted (two blobs)
ApiKey                       hashed bearer tokens + caps + usage
AgentAction                  the audit trail — including refusals
TelegramLink · TelegramCode  chat binding and its one-shot codes
AuthNonce                    wallet ownership challenges
OAuthCredential              Claude connector tokens
```

Amounts are stored as **strings** of raw 6-decimal integers. That survives JSON
travelling past 2⁵³ and keeps every total exact.

Four migrations, applied automatically by the Docker entrypoint
(`npx prisma migrate deploy && node src/index.js`).

### Deployed on Render — free tier

The API runs on **Render's free instance**, which **spins down after a period of
inactivity**. On the first request after it has been idle, the service has to
cold-start before it answers:

> **Expect up to ~50 seconds of delay on the first visit.** Charts, invoice lists
> and the dashboard are empty or slow until the instance is awake; every
> subsequent request is normal speed until it idles again.

This also affects anything the backend does on its own schedule — the chain
indexer and the Telegram long-poller pause while the instance is asleep, so
alerts and dashboard figures can lag until traffic wakes it. It is a limitation
of the free plan, not of the design; a paid instance runs continuously.

---

## Security

Automation signs transactions without a human in the loop, so the blast radius
has to be bounded by construction. Four things do that.

### 1. Burner wallet, encrypted at rest (AES-256-GCM)

Each user gets a **burner keypair** — a signing wallet separate from the one
they connect with. The private key is stored as two blobs:

| Blob | Encrypted with | Used for |
|---|---|---|
| `encryptedKeyUser` | the user's password (PBKDF2-SHA256, 600k iterations) | recovery, in the browser |
| `encryptedKeyServer` | `BURNER_WRAPPING_KEY` | server-side signing for automation |

Neither side can act alone. Nulling `encryptedKeyServer` is a **kill switch** —
automation stops instantly and nothing else is affected. Sweeping funds back to
the owner is done entirely client-side; the server can never move money on its
own.

> `BURNER_WRAPPING_KEY` encrypts every user's key. **Rotate it and every stored
> key becomes unrecoverable.**

### 2. API keys are capped, not trusted

A key is a bearer token scoped to one burner, stored only as a hash. It carries
a **per-invoice cap** and a **rolling daily cap**, enforced server-side against
a counter — a caller cannot talk its way past them, however it is prompted.
Revocation is immediate. The plaintext is shown exactly once.

### 3. Wallet ownership is proved, not assumed

Sensitive routes require a signature over a one-shot challenge nonce. The proof
*is* the identity: a route cannot act on a wallet it cannot prove control of,
and replaying a nonce fails. Addresses are canonicalised before signing, so
casing differences between wallets cannot break verification.

### 4. Agents inherit the limits

Claude and Telegram get no privileged path. They act through the same API key,
with the same caps, and every action is written to `AgentAction` — **including
refusals**, so "the agent cannot overspend" is demonstrable rather than asserted.

---

## Agents

### Claude over MCP

One connector link. No key pasted anywhere.

```
Claude → Settings → Connectors → Add custom connector → paste the link
```

The link carries a short-lived token that *maps to* an API key's authority —
never key material. The server binds the newest active key itself. Revoke the
key and the connection dies immediately.

**9 tools** — `list_invoices` · `get_invoice` · `get_balance` · `get_summary` ·
`create_invoice` · `create_itemized_invoice` · `quote_payment` · `pay_invoice` ·
`cancel_invoice`

**Auth** — OAuth 2.1 with PKCE S256: RFC 8414 metadata, RFC 9728
protected-resource metadata, RFC 7591 dynamic client registration.

> The connector needs a public **https** URL. On localhost Claude cannot open
> the link and quietly falls back to asking for a bearer token by hand. Set
> `MCP_BASE_URL` in production; `bash scripts/tunnel.sh` for local development.

### Telegram

`@invoxel_bot` — 14 commands including `/create`, `/pay`, `/confirmpay`,
`/cancel`, `/balance`, `/invoices`, `/status`, `/actions`, `/alerts`, `/mute`,
`/apikey`, `/link`, `/unlink`.

Wallets link with a six-character code from the dashboard. Codes are single-use,
expire after 10 minutes, and match case-insensitively because people type them
into phones.

Telegram doubles as the **audit channel**: it reports what automation did,
including what it refused.

---

## Network

| | |
|---|---|
| Chain | QDay Aevum Testnet · **44005** (`0xabe5`) |
| RPC | `https://rpc-test.qday.info` |
| Explorer | `https://explorer-test.qday.info` |
| Gas token | tQDAY (18 dp) — base fee ~7 wei, live traffic is type-2 |
| Stablecoin | tUSD8 `0x456569838f1d43009A91ebA4263147Afd7233483` (6 dp) |
| tUSD8 faucet | `0x4551B2a3dE4F43e6613E23edf798Ab4FB0211564` |
| EVM target | **Shanghai** — no Cancun opcodes |
| `eth_getLogs` | hard cap **1000 blocks** |

tUSD8 is a stock Circle FiatToken V2 fork. Its EIP-712 domain
(`name "tUSD8"`, `version "2"`) and all three typehashes were verified
**byte-for-byte against the live chain** rather than trusted from documentation,
so the off-chain signature rails work without vendor quirks.

### The Shanghai gate

Aevum runs **Shanghai**, not Cancun. Solidity 0.8.24 emits `MCOPY` and `TSTORE`
under `viaIR`, and OpenZeppelin 5.2+ uses `mcopy` — bytecode that deploys and
then reverts at runtime. So the build targets Shanghai explicitly, pins
OpenZeppelin to **exactly 5.1.0**, and runs a gate that walks the **compiled
bytecode** (stripping CBOR metadata, respecting PUSH operands) and fails on any
Cancun opcode. `config.js` refuses to start if `CHAIN_ID` disagrees with the
deployed addresses.

---

## Quickstart

```bash
bash scripts/dev-setup.sh     # postgres + deps + migrations
bash scripts/docker-up.sh     # database only (default)
npm run dev                   # backend :3001, frontend :5173
```

`docker-up.sh` checks the ports first and names whatever is holding them, so a
stale process cannot silently swallow your changes. `docker-up.sh stack` brings
everything up in containers.

Contracts:

```bash
cd contract && npm install
npx hardhat test                                   # 47 tests
npx hardhat run scripts/check-network.js
# 1. put a funded testnet key in contract/.env  →  DEPLOYER_KEY=0x...
npx hardhat run scripts/deploy.js --network aevum
npm run export-abi                                 # → frontend/src/contracts
```

---

## Deploying

| Piece | Host | Why |
|---|---|---|
| Web app | **Vercel** | static Vite build |
| PostgreSQL | **Supabase** | it does not host Node apps |
| Backend | **Render** | needs a persistent process |

Set **Root Directory** to `frontend` in Vercel, then replace the one placeholder
in `frontend/vercel.json` with wherever the backend is deployed. That proxy keeps
the app on a single origin — no CORS to configure — and makes deep links like
`/app/pay/0x…` work on refresh.

For Supabase use the **direct** connection string (port 5432), not the pooled
one (6543): Prisma migrations need a session-persistent connection.

Set `MCP_BASE_URL` on the backend to its public **https** URL. It is what the
Claude connector link is built from, and without it the OAuth metadata falls
back to `http://localhost`.

Secrets — `BURNER_WRAPPING_KEY`, `RELAYER_KEY`, `BOT_TOKEN`, `DATABASE_URL` —
belong on the **backend host's** environment. Vercel's variables are not visible
to it.

---

## Testing

| Suite | Covers |
|---|---|
| `contract/test/` | **47 tests** — invoices of both kinds, three rails, per-line accounting, caps |
| `test-oauth` | OAuth 2.1 handshake, PKCE, dynamic client registration |
| `test-mcp` | MCP handshake, tool schemas, caps, link reachability |
| `test-telegram` | code link / expire / replay, commands, notification routing |
| `test-burner-api` | wallet proof, key caps, kill switches, audit trail |
| `test-ui-flows` | live flows against Aevum |
| `test-relay` | chain → indexer → API → relayer → chain, all three rails |
| `frontend/scripts/test-pages.mjs` | every page renders with real content |
| `frontend/scripts/test-pdf.mjs` | statements, incl. 150-row accounts |

All funding-dependent tests are adaptive: a low balance reports a skip rather
than a false failure.

---

## Status

Working end to end on Aevum testnet: issuing, paying on all three rails,
itemized settlement, the indexer, the dashboard, PDF statements, Telegram,
Claude over MCP, and burner automation with capped keys and a full audit trail.

Known limitations:

- **Render free tier cold-starts** (~50s on first visit) — see *Backend and data*.
- Issuing an invoice costs the issuer gas; only *paying* is gasless.
- The explorer's source verifier is not working, so contracts are verified by
  rebuilding from the documented compiler settings.
