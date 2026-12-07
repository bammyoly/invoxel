# INVOXEL backend

Node 22 (ESM) · Express · Prisma + PostgreSQL · viem.

Four jobs in one process: index the chain, serve the REST API, relay
signature-authorised payments, and — from day 7 — carry the Telegram audit
channel and the MCP agent surface.

```
src/
├── index.js              entry · middleware · shutdown
├── config.js             env validation + generated contract artifacts
├── chain/
│   ├── client.js         viem clients · retry/backoff · circuit breaker · chunked getLogs
│   └── indexer.js        polling indexer with a persisted cursor
├── api/
│   ├── index.js          /health · /stats · /auth/challenge · mounts
│   ├── invoices.js       /invoices · /invoices/:id
│   ├── dashboard.js      /dashboard/:wallet
│   ├── relay.js          /relay/quote · /relay/authorization · /relay/permit
│   ├── burner.js         burner wallet + API keys + audit log
│   ├── telegram.js       link-code · status · prefs · mute · unlink
│   └── public.js         ← the agent surface (Telegram + Claude MCP)
├── bot/
│   ├── index.js          long polling · command dispatch
│   ├── commands.js       fourteen commands, all thin clients of the API
│   └── notifier.js       outbound alerts from the indexer and from agents
├── mcp/
│   ├── index.js          MCP server · stdio transport
│   ├── tools.js          nine tools with model-facing descriptions
│   └── client.js         standalone client for the agent API
├── relayer/index.js      EIP-3009 and EIP-2612 submission
├── db/client.js          Prisma singleton
├── lib/                  logger · errors · revert decoding · money
│                         burnerCrypto · burnerSigner · apiKeyAuth · walletAuth
└── contracts/            generated — `npm run export` in contract/
```

---

## Running it

```bash
# PostgreSQL
sudo pg_ctlcluster 15 main start
sudo -u postgres psql -c "CREATE ROLE invoxel LOGIN PASSWORD '...' CREATEDB;"
sudo -u postgres psql -c "CREATE DATABASE invoxel OWNER invoxel;"

cp .env.example .env     # fill DATABASE_URL and RELAYER_KEY
npm install
npm run db:migrate
npm start                # http://localhost:3001
```

`npm run db:studio` opens a database browser. `node scripts/test-relay.js`
runs the full-stack check described below.

---

## Endpoints

| Method | Path | Notes |
|---|---|---|
| GET | `/api/health` | deep check — DB, RPC, indexer lag, relayer balance |
| GET | `/api/stats` | protocol totals, rail split, gasless share |
| GET | `/api/invoices` | `creator` · `recipient` · `party` · `status` · `kind` · `limit` · `offset` |
| GET | `/api/invoices/:id` | full invoice with line items |
| GET | `/api/dashboard/:wallet` | issued vs received, settlement rate, rail mix |
| POST | `/api/auth/challenge` | one-shot message for the wallet to sign |
| GET | `/api/relay/quote` | amount to sign, read from the contract |
| POST | `/api/relay/authorization` | gasless settlement (EIP-3009) |
| POST | `/api/relay/permit` | one-transaction settlement (EIP-2612) |

### Burner wallet and API keys — signed proof required

| Method | Path | Notes |
|---|---|---|
| GET | `/api/burner?wallet=` | metadata only, no proof needed |
| GET | `/api/burner/balances?wallet=` | public on-chain lookups |
| POST | `/api/burner/create` | registers a burner + server signing copy |
| GET | `/api/burner/export?wallet=` | password-encrypted backup, for recovery |
| POST | `/api/burner/enable-automation` | rebuilds the server signing copy |
| POST | `/api/burner/disable-automation` | **kill switch** — deletes it |
| DELETE | `/api/burner` | removes the burner and revokes all keys |
| POST/GET | `/api/burner/keys` | mint (plaintext shown once) / list |
| DELETE | `/api/burner/keys/:id` | revoke — takes effect immediately |
| GET | `/api/burner/actions` | audit trail, denials included |

### Telegram

| Method | Path | Notes |
|---|---|---|
| GET | `/api/telegram/status?wallet=` | linked state, prefs, bot URL |
| POST | `/api/telegram/link-code` | **signed proof required** — one-time code |
| POST | `/api/telegram/prefs` | per-event notification toggles |
| POST | `/api/telegram/mute` | pause alerts without unlinking |
| POST | `/api/telegram/unlink` | detach |

### The agent surface — `Authorization: Bearer ivx_live_…`

One API, three callers: the Telegram bot, the Claude MCP server, and anything
external. Same semantics and, crucially, **same enforcement** — the caps do not
care which caller is asking.

| Method | Path | Notes |
|---|---|---|
| GET | `/api/public/me` | key validity, caps, remaining allowance |
| GET | `/api/public/balance` | burner tUSD8 and tQDAY |
| POST | `/api/public/invoices` | create a single invoice |
| POST | `/api/public/invoices/itemized` | create an itemized invoice |
| GET | `/api/public/invoices` | list the burner's invoices |
| GET | `/api/public/invoices/:id` | detail |
| POST | `/api/public/invoices/:id/pay` | settle gaslessly |
| POST | `/api/public/invoices/:id/cancel` | creator only |
| GET | `/api/public/actions` | what this key has done, denials included |

`/api/health` returns **503** when the indexer falls more than 500 blocks
behind or the relayer runs low on tQDAY. A shallow 200 would hide exactly the
two failures that actually happen in practice.

---

## The Telegram bot

**@invoxel_bot**, long-polling. Fourteen commands — link, apikey, balance,
invoices, status, create, pay, confirmpay, cancel, actions, alerts, mute,
unlink, help.

**It is a caller, not a component.** Every command goes through `/api/public/*`
over HTTP with a Bearer key, exactly like any external agent would. There is no
first-party shortcut. That is what keeps the Telegram bot and the Claude MCP
server from drifting apart: if the API starts refusing something, both start
failing identically.

`/pay` and `/confirmpay` are two steps on purpose. A chat message that spends
money the moment it is typed is a bad habit to build, even on a testnet.

**The API key is stored encrypted, not in the clear.** To call the agent API the
bot needs the plaintext key at request time, so it is kept under
`BURNER_WRAPPING_KEY` with the same AES-256-GCM scheme as the burner signing
key, and decrypted only in request scope. Storing it plainly would have meant
the database held usable bearer tokens, which is exactly what `ApiKey.keyHash`
exists to prevent.

**Linking is asymmetric.** The dashboard issues a short-lived code and needs a
signed wallet proof to do it — issuing that code is what would let someone else
receive your payment alerts. The chat side only has to type six characters.

**Notifications are best-effort and cannot break anything.** A Telegram outage
logs a warning and carries on; the event is already persisted and the payment
already settled. Refusals are mirrored alongside successes, because the
interesting thing an agent does is usually the thing that got stopped.

## The Claude MCP server

`npm run mcp` starts a stdio MCP server. Nine tools — exactly the surface
agreed for the agent:

| Tool | Effect |
|---|---|
| `list_invoices` | read — filter by role and status |
| `get_invoice` | read — full detail with line items |
| `get_balance` | read — balances **and remaining allowance** |
| `get_summary` | read — counts, settlement rate, recent actions |
| `quote_payment` | read — what a payment would cost, and whether it fits |
| `create_invoice` | capped |
| `create_itemized_invoice` | capped on the **total**, not per line |
| `pay_invoice` | capped, gasless |
| `cancel_invoice` | no spend |

### Wiring it into Claude Desktop

Add to `claude_desktop_config.json` (or `~/.claude/mcp_servers.json` for Claude
Code):

```json
{
  "mcpServers": {
    "invoxel": {
      "command": "node",
      "args": ["/absolute/path/to/invoxel/backend/src/mcp/index.js"],
      "env": {
        "INVOXEL_API_URL": "https://your-backend.example.com",
        "INVOXEL_API_KEY": "ivx_live_…"
      }
    }
  }
}
```

The key is the one from the dashboard, shown once at creation. It authorises
*capped intent* — this process cannot sign anything itself; the burner's
private key never leaves the server it lives on.

#### Read-your-own-writes

`POST /api/public/invoices` writes the row itself rather than leaving it to the
indexer, and `pay_invoice` settles the row in the same call. Without that,
"create an invoice, then read it back" returns 404 for as long as the indexer
takes to poll — which reads exactly like the create having failed.

Both paths share `lib/invoiceStore.js`, so the row is built one way whoever
writes it. They cannot drift: the indexer skips rows that already exist, so the
first writer's version would otherwise silently win.

Two things that are easy to get wrong and were:

- `amount` is stored as a string of raw 6-decimal units, because that survives a
  JSON round-trip past 2^53. Prisma therefore cannot `_sum` it — the total is
  computed in code.
- Wallet ownership proofs embed the address in the signed message, so it has to
  be canonicalised. A checksummed challenge against a lowercase request is a
  different message and fails with "Invalid signature" — which looks like a bad
  signature and hits every client that normalises addresses differently.

## Design notes specific to the MCP

**stdout is the protocol.** A stdio transport means a stray `console.log`
corrupts every tool call, sometimes silently. All diagnostics go to stderr.

**The client is standalone on purpose.** It talks to the API over HTTP rather
than importing the server's route handlers, so it can run wherever Claude runs
— including a different machine. A "client" that imports the server is not
really a client.

**Failures are written for a model.** Every refusal says what did *not* happen
("nothing was created or paid") and what would change it. An agent that cannot
distinguish "blocked" from "partially applied" will retry blindly, which on a
spending tool is the failure that matters. `pay_invoice`'s description states
outright that an over-cap payment is refused, never partially applied.

**Reads carry the allowance forward.** `get_balance` and `quote_payment` cache
the caller's real caps and remaining allowance, so a later refusal quotes their
numbers rather than generic limits.

## The safety model

There is **no human approval step**. An agent runs unattended; the guardrail is
the spending envelope, not a prompt.

1. **The cap is not enforced by the model.** It is a server-side check against a
   SHA-256 key hash and a rolling daily counter. A confused, injected, or
   adversarial agent hits exactly the same wall — the limit does not live in the
   context window.
2. **The agent never holds a key.** The burner's private key sits AES-256-GCM
   encrypted under `BURNER_WRAPPING_KEY`, which the agent cannot reach. It holds
   a bearer token authorising *capped intent*, not signing authority.
3. **Blast radius is bounded by construction.** The burner is funded
   deliberately and separately from the main wallet. Worst case is the daily
   cap, not the user's balance.
4. **Two instant kill switches.** Revoke an API key, or disable automation —
   which deletes `encryptedKeyServer` outright so the server cannot sign at all.
   The user's password-encrypted copy survives for recovery.
5. **Payment is gasless**, so an agent never needs a tQDAY balance to stay
   unattended. Creation is not: the burner is `msg.sender`, so it must hold gas.
6. **Everything is auditable.** Every action, allowed or denied, is written to
   `AgentAction` and readable at `/api/public/actions`. The denials are what make
   "it cannot overspend" checkable rather than merely asserted.

### Wallet ownership proof

The dashboard endpoints can read and write signing material, so knowing an
address is not a sufficient identity. They require a signature over a one-shot
server challenge (`/api/auth/challenge`), which proves the caller holds the key
without revealing it and without any on-chain transaction. Nonces are
single-use, expire after five minutes, and are bound to the address being acted
on. Routes then act on the *proved* address, never one supplied in the body.

### Read-your-own-writes

`POST /api/public/invoices` writes the row itself rather than leaving it to the
indexer, and `pay_invoice` settles the row in the same call. Without that,
"create an invoice, then read it back" returns 404 for as long as the indexer
takes to poll — which reads exactly like the create having failed.

Both paths share `lib/invoiceStore.js`, so the row is built one way whoever
writes it. They cannot drift: the indexer skips rows that already exist, so the
first writer's version would otherwise silently win.

Two things that are easy to get wrong and were:

- `amount` is stored as a string of raw 6-decimal units, because that survives a
  JSON round-trip past 2^53. Prisma therefore cannot `_sum` it — the total is
  computed in code.
- Wallet ownership proofs embed the address in the signed message, so it has to
  be canonicalised. A checksummed challenge against a lowercase request is a
  different message and fails with "Invalid signature" — which looks like a bad
  signature and hits every client that normalises addresses differently.

## Design notes

**The 1000-block wall.** Aevum rejects any `eth_getLogs` span wider than 1000
blocks. `getLogsChunked` splits the range at 900 and yields chunk by chunk, and
the cursor is persisted only after a chunk fully applies — so a failure
mid-backfill resumes rather than restarting. The initial backfill of ~63k
blocks took 27 seconds.

**Amounts are public now, which makes the indexer cheap.** Events carry the
amounts, so rendering an invoice needs no contract calls. Only two things are
read back: `memo`, which isn't emitted, and the line items of an itemized
invoice. Both happen once, at creation.

**No RPC rotation.** Aevum has one public RPC, so the three-provider failover
that made sense elsewhere would be theatre. Instead: bounded retries with
exponential backoff, a circuit breaker that opens for 30s after repeated
failures, and a cursor that holds position rather than skipping blocks.
Contract reverts are classified as deterministic and fail immediately — before
that distinction existed, a revert cost four retries and 4.5 seconds.

**Reverts are translated, not leaked.** `lib/revert.js` maps each of the
contract's custom errors to a status code and a sentence. `ItemAlreadyPaid`
becomes `409 ITEM_ALREADY_PAID`, not a twenty-line viem dump. This matters more
than usual here because an LLM agent will be reading these responses.

**Money never touches a float.** tUSD8 amounts move as raw 6-decimal integers
in strings, become BigInt for arithmetic, and are formatted once at the API
boundary.

**Effective status.** On-chain status only becomes `EXPIRED` once someone calls
`markExpired`. The API derives the effective status from `dueAt` so the UI
matches `getEffectiveStatus`, and returns the raw value as `onChainStatus`
alongside it.

**The relayer is a postman, not an approver.** Authority lives in the payer's
EIP-712 signature, which tUSD8 verifies itself and which binds both the amount
and the recipient contract. The relayer cannot redirect funds, change an
amount, or settle an invoice nobody signed for. Every submission is simulated
under the relayer's own account first, so a revert costs nothing.

---

## Full-stack verification

`node scripts/test-relay.js` — nothing mocked:

```
1. create an invoice on Aevum
2. wait for the indexer to pick it up (asserts the memo indexed correctly)
3. quote the amount from the contract via the API
4. payer signs EIP-3009 off-chain
5. POST /api/relay/authorization
6. wait for the indexer to reflect PAID, assert rail == AUTHORIZATION
7. re-quote the settled item, assert a clean 409
```

Last run: settled 0.1 tUSD8, relayer paid 166,965 gas, and the payer's tQDAY
balance was **unchanged** — the script fails if it moves.

---

## Environment

| Variable | Purpose |
|---|---|
| `DATABASE_URL` | PostgreSQL connection string |
| `AEVUM_RPC_URL` | defaults to `https://rpc-test.qday.info` |
| `CHAIN_ID` | 44005 — refuses to start if it disagrees with `addresses.json` |
| `INDEXER_ENABLED` / `INDEXER_POLL_MS` | indexer toggle and cadence |
| `RELAYER_ENABLED` / `RELAYER_KEY` | gas-paying wallet for the signature rails |
| `BURNER_WRAPPING_KEY` | AES-256-GCM wrapping key for burner signing keys. **Rotating it invalidates every stored key.** |
| `PUBLIC_APP_URL` | base for payment links returned to agents |
| `ENABLE_BOT` | Telegram on/off |
| `BOT_TOKEN` | **secret** — Telegram bot API token |
| `BOT_USERNAME` | used in link deep-links and message footers |
