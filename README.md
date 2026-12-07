# INVOXEL

Stablecoin invoicing on the **QDay Aevum testnet** (chain 44005). Issue single
or itemized invoices in tUSD8 and get paid on-chain — including **gaslessly**,
where the payer signs an authorization and never holds the gas token.

Then let an agent do the work: a **burner wallet** signs for you server-side,
inside per-key spending limits, reachable from **Claude over MCP** and from
**Telegram**.

Built for **Aevum Builder Challenge #1**.

---

## What it does

| | |
|---|---|
| **Invoices** | Single or itemized (up to 50 lines), with memo, due date and per-item settlement |
| **Three settlement rails** | Direct · Permit (EIP-2612) · Gasless (EIP-3009) |
| **Gasless payment** | Payer signs off-chain; a relayer submits. Payer needs **zero** tQDAY |
| **Item-level payment** | Pay one line of an itemized invoice, or several, or the lot |
| **Dashboard** | Status breakdown, issued vs received, rail usage, wallet activity over time |
| **Search** | Find invoices by id, tx hash, title, memo or counterparty |
| **PDF statements** | Accountant-ready, with tx references per row |
| **Automation** | Burner wallet + capped API keys + full audit trail |
| **Claude MCP** | 9 tools over OAuth 2.1 — connect once, transact from Claude |
| **Telegram** | 14 commands: create, pay, cancel, balances, alerts |
| **Wallet ownership proof** | Signed challenge, one-shot nonce, no password |

---

## Layout

```
invoxel/
├── contract/     Hardhat · Solidity 0.8.24 · Shanghai EVM
│   ├── contracts/
│   │   ├── InvoiceRouter.sol        invoices + 3 settlement rails
│   │   ├── interfaces/ITUSD8.sol    tUSD8: ERC-20 + EIP-2612 + EIP-3009
│   │   └── mocks/MockUSD8.sol       local-test token (never deployed)
│   ├── scripts/
│   │   ├── check-network.js         read-only preflight
│   │   ├── deploy.js                deploy + export to frontend
│   │   ├── export-abi.js            ABIs + addresses → frontend/src/contracts
│   │   └── e2e-aevum.js             all three rails against live tUSD8
│   ├── tasks/check-shanghai.js      Cancun-opcode gate
│   └── test/                        47 tests
│
├── backend/      Node · Express · Prisma + PostgreSQL · indexer · Telegram · MCP
│   ├── src/chain/                   viem clients, chunked logs, polling indexer
│   ├── src/api/                     invoices · dashboard · relay · burner · telegram · public · mcp
│   ├── src/bot/                     Telegram bot + notifier
│   ├── src/mcp/                     MCP server, OAuth 2.1, stdio + streamable HTTP
│   └── scripts/                     6 test suites (OAuth, MCP, Telegram, burner, UI, relay)
│
└── frontend/     Vite · React 18 · wagmi v2 · RainbowKit v2 · Tailwind v4
    └── src/contracts/               generated — do not edit by hand
```

---

## The security model

Automation has to sign transactions without a human in the loop, and that is
only safe if the blast radius is bounded. Four things do that.

### 1. Burner wallet, encrypted at rest (AES-256-GCM)

Each user gets a **burner keypair** — a dedicated signing wallet, separate from
the one they connect with. The private key is stored as two blobs:

| Blob | Encrypted with | Used for |
|---|---|---|
| `encryptedKeyUser` | the user's password (PBKDF2-SHA256, 600k iterations) | recovery, in the browser |
| `encryptedKeyServer` | `BURNER_WRAPPING_KEY` | server-side signing for automation |

Neither side can act alone. Nulled `encryptedKeyServer` is a **kill switch** —
automation stops instantly and nothing else is affected. Sweeping funds back to
the owner is done entirely client-side; the server is never able to move money
on its own.

`BURNER_WRAPPING_KEY` encrypts every user's key. **Rotate it and every stored
key becomes unrecoverable.**

### 2. API keys are capped, not trusted

A key is a bearer token scoped to one burner, stored only as a hash. It carries
a **per-invoice cap** and a **rolling daily cap**, enforced server-side against
a counter — a caller cannot talk its way past them, however it is prompted.
Revocation is immediate, and the plaintext is shown exactly once.

### 3. Wallet ownership is proved, not assumed

Sensitive routes require a signature over a one-shot challenge nonce. The proof
is the identity: a route cannot act on a wallet it cannot prove control of, and
replaying a nonce fails. Addresses are canonicalised before signing, so casing
differences between wallets cannot break verification.

### 4. Agents inherit the limits

Claude and Telegram never get a privileged path. They act through the same API
key, with the same caps, and every action is written to an audit trail —
**including refusals**, so "the agent cannot overspend" is demonstrable rather
than asserted.

---

## Claude over MCP

A single connector link. No key pasted anywhere.

```
Open Claude → Settings → Connectors → Add custom connector
Paste the link
Approve
```

The link carries a short-lived token that *maps to* an API key's authority —
never key material. The server binds the newest active key itself. Revoke the
key and the connection dies immediately.

**Tools** (9): `list_invoices` · `get_invoice` · `get_balance` · `get_summary` ·
`create_invoice` · `create_itemized_invoice` · `quote_payment` · `pay_invoice` ·
`cancel_invoice`

**Transport**: `@modelcontextprotocol/sdk` over stdio (local) or streamable HTTP
(remote). **Auth**: OAuth 2.1 with PKCE S256 — RFC 8414 metadata, RFC 9728
protected-resource metadata, RFC 7591 dynamic client registration.

> The connector needs a public **https** URL. On localhost Claude cannot open
> the link and quietly falls back to asking for a bearer token by hand. Run
> `bash scripts/tunnel.sh` for development, or set `MCP_BASE_URL` in
> production. The app warns you when a link is unreachable.

---

## Telegram

`@invoxel_bot` — 14 commands, including `/create`, `/pay`, `/confirmpay`,
`/cancel`, `/balance`, `/invoices`, `/status`, `/actions`, `/alerts`, `/mute`,
`/apikey`, `/link`, `/unlink`.

Wallets link with a six-character code from the dashboard
(`/link K7M2PQ`) — no address to copy, no bot to trust with a key. Codes are
single-use, expire after 10 minutes, and are matched case-insensitively because
people type them into phones.

Telegram doubles as the **audit channel**: it reports what automation did,
including what it refused.

---

## Live on Aevum

| | |
|---|---|
| **InvoiceRouter** | [`0xf10e9DdFB2aE67604f230b7CE4A1A560268EDf79`](https://explorer-test.qday.info/address/0xf10e9DdFB2aE67604f230b7CE4A1A560268EDf79) |
| Deploy block | 4,547,739 |
| Deploy tx | [`0x96d0a1f1…c31ece`](https://explorer-test.qday.info/tx/0x96d0a1f15266f6ee6d1fa4f5751edfbbaa952e155f6fe5287817ae6c01c31ece) |
| Gas used | 2,527,751 |
| Deployer | `0x76233C3D6c4D1A715Acad5D83031E686b2a88349` |

The explorer's source verifier is not working yet, so verify by rebuilding:
`solc 0.8.24`, optimizer on at 200 runs, `viaIR`, `evmVersion: shanghai`,
OpenZeppelin pinned to 5.1.0.

The deployer holds **no admin power** — `InvoiceRouter` is not `Ownable`. There
is no owner, no pause switch and no upgrade path. It does one thing.

### End-to-end proof, all three rails on live tUSD8

Run with `npm run e2e:aevum`; transcript in `contract/deployments/e2e-44005.json`.

| Rail | Invoice | Payer gas spent | Tx |
|---|---|---|---|
| **Gasless** (EIP-3009) | 0.25 tUSD8 | **0 tQDAY** | [`0x592d736d…583d5`](https://explorer-test.qday.info/tx/0x592d736d41ddf8926f2b1fceb0405ad401a858bdd838de8ff5ae8b26b80583d5) |
| **Permit** (EIP-2612) | 0.25 tUSD8 | **0 tQDAY** | [`0x8b44dc0d…bcb17`](https://explorer-test.qday.info/tx/0x8b44dc0db2706dbd3f5c8927fc77b8f5d0c52a240e4033edb666882b7edbcb17) |
| **Direct** (itemized, 2 lines) | 0.25 tUSD8 | payer's own | [`0xb02e0c6f…32240`](https://explorer-test.qday.info/tx/0xb02e0c6fab0061b34bb00fe18b712ebc856e571558ea4f34dba2d6753bd32240) |

The payer `0x078Cb9c6…2d20` was generated fresh for the run and funded with
tUSD8 only. Its tQDAY balance was asserted to be **exactly 0 before and after**
both signature rails — the script aborts otherwise. It was given gas only
afterwards, so the direct rail could be exercised as well.

Router residue after settlement: **0 tUSD8**. Funds pass through in the same
transaction and never rest in the contract.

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
byte-for-byte against the live chain, so off-chain signatures work without
vendor quirks.

---

## Settlement rails

| Rail | Entry point | Payer signs | Payer pays gas | Needs approval |
|---|---|---|---|---|
| Direct | `payItem` / `payItems` | transaction | yes | yes, beforehand |
| Permit | `payWithPermit` | EIP-2612 | **no** (relayable) | no |
| Gasless | `payWithAuthorization` | EIP-3009 | **no** | no |

The two signature rails never consult `msg.sender` for authority — tUSD8
recovers the signer and reverts unless it is the invoice recipient. A relayer
can submit, but cannot redirect, re-price or replay.

One itemized invoice can be settled across all three rails at once, with
per-item accounting.

---

## Quickstart

### Contracts

```bash
cd contract
npm install
npx hardhat test              # 47 tests
npx hardhat run scripts/check-network.js
# 1. put a funded testnet key in contract/.env  →  DEPLOYER_KEY=0x...
npx hardhat run scripts/deploy.js --network aevum
npm run export-abi            # → frontend/src/contracts
```

### Everything at once

```bash
bash scripts/dev-setup.sh     # postgres + deps + migrations
bash scripts/docker-up.sh     # database only (default)
npm run dev                   # backend :3001, frontend :5173
```

`docker-up.sh` checks the ports first and names whatever is holding them — a
stale process will not silently swallow your changes. `docker-up.sh stack`
brings up the whole thing in containers. See `guide.md` for Docker and the
Supabase production cutover.

---

## The site

### The landing page

Marketing pages are separate from the app: **Home · Docs · Protocol · FAQ**, with
**Open app** at the far right of the top nav. The app itself uses a collapsible
left sidebar — icon-only when you want the room.

Warm cream canvas, orange accent, dark brown ink, with a **dark/light toggle**.
Glass panels, shimmer skeletons while analytics load.

### The docs are a book

The docs page is a two-page spread that turns like a book: title and summary on
the left, full text on the right, flipping between twelve chapters —
Quickstart, Concepts, Architecture, Settlement rails, Contracts, Security model,
Backend & data, Burner & API keys, Claude MCP, Telegram, HTTP API, Network.

### Issuing and paying

Create a single invoice or an itemized one with up to 50 lines. Pay from the
app, or hand a payment link to an agent. Itemized invoices let you settle line
by line and see which rail each item used.

---

## The Shanghai gate

Aevum runs **Shanghai**, not Cancun. Solidity 0.8.24 emits `MCOPY` and `TSTORE`
under `viaIR`, and OpenZeppelin 5.2+ uses `mcopy` — both would deploy bytecode
that reverts at runtime.

So: `evmVersion: shanghai`, OpenZeppelin pinned to **exactly 5.1.0**, and
`tasks/check-shanghai.js` walks the actual compiled bytecode (stripping CBOR
metadata, respecting PUSH operands) and fails the build on any Cancun opcode.
`config.js` refuses to start if `CHAIN_ID` disagrees with the deployed addresses.

---

## Testing

| Suite | Covers |
|---|---|
| `contract/test/` (47) | invoices, both kinds, three rails, per-item accounting, caps |
| `test-oauth` (24) | OAuth 2.1 handshake, PKCE, dynamic client registration |
| `test-mcp` (69) | MCP handshake, tool schemas, caps, link reachability |
| `test-telegram` (55) | code link/expire/replay, commands, notification routing |
| `test-burner-api` (~40) | wallet proof, key caps, kill switches, audit trail |
| `test-ui-flows` | live flows against Aevum |
| `test-relay` | chain → indexer → API → relayer → chain, all three rails |
| `frontend/scripts/test-pdf` | statement generation, 150-row accounts |
| `frontend/scripts/test-pages` | every page renders with real content |

All funding-dependent tests are adaptive: a low balance reports a skip rather
than a false failure.

---

## Deploying

Three pieces, three hosts. See `guide.md` for the full walkthrough.

| Piece | Host | Why there |
|---|---|---|
| Web app | **Vercel** | static Vite build |
| PostgreSQL | **Supabase** | it does not host Node apps |
| Backend | **Fly.io / Railway / Render** | needs a persistent process |

The backend cannot go on Vercel or Supabase. Three things in it never stop:
the Telegram bot long-polls, the indexer polls, and MCP sessions live in memory
(`src/mcp/http.js`). A function that exits loses all three.

### Vercel

Set **Root Directory** to `frontend`. Then replace the one placeholder in
`frontend/vercel.json` with wherever the backend is deployed:

```json
"destination": "https://YOUR-BACKEND-UPSTREAM/api/:path*"
```

That proxy keeps the app on a single origin, so the API is called as plain
`/api/...` and there is no CORS to configure. It also makes deep links like
`/app/pay/0x…` work on a refresh, which they otherwise will not.

### Backend

Set `MCP_BASE_URL` to the backend's public **https** URL. It is what the Claude
connector link is built from, and without it the link points at localhost —
which Claude cannot open, so it falls back to asking for a bearer token by hand.

For Supabase, use the **direct** connection string (port 5432), not the pooled
one (6543): Prisma migrations need a session-persistent connection.

---

## Status

Working end to end on Aevum testnet: issuing, paying on all three rails,
itemized settlement, the indexer, the dashboard, PDF statements, Telegram,
Claude over MCP, burner automation with capped keys and an audit trail.

Not yet: production deployment (Vercel + Supabase + a persistent host for the
backend — see `guide.md`, Stage 2).
