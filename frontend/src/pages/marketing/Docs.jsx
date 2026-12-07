import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Reveal } from '../../components/marketing/primitives';
import { INVOICE_ROUTER_ADDRESS, TUSD8_ADDRESS, explorerAddress } from '../../contracts';

/**
 * Documentation, as a book.
 *
 * Each chapter is one spread: its title and a one-line brief on the left, the
 * full text on the right. Advancing swings the new page in around the spine,
 * which keeps a long reference from becoming one undifferentiated wall — you
 * are always reading *a chapter*, and you can see how far into the book you are.
 */

const CHAPTERS = [
  {
    title: 'Quickstart',
    brief: 'Run it locally, and what the contracts need before they can be deployed.',
    body: (
      <>
        <p>
          The fastest path is the hosted app: open it, connect a wallet on Aevum,
          and issue an invoice. To run it yourself you need Node 22 and PostgreSQL.
        </p>

        <h3>Running locally</h3>
        <pre><code>{`# 1. database — Docker is the low-friction path
docker compose up -d postgres

# 2. backend
cd backend
cp .env.example .env
npm install
npm run db:migrate
npm start                    # http://localhost:3001

# 3. frontend
cd ../frontend
npm install
npm run dev                  # http://localhost:5173`}</code></pre>

        <p>
          The frontend proxies <code>/api</code> to the backend, so the browser never
          needs to know the API's address. Everything in containers instead:
          <code> bash scripts/docker-up.sh</code>.
        </p>

        <h3>Deploying contracts</h3>
        <pre><code>{`cd contract
npm test                  # compile → Shanghai check → 47 tests
npm run verify:chain      # read-only preflight against live Aevum
npm run deploy:aevum      # deploys, then exports ABIs to both apps`}</code></pre>

        <p>
          <code>deploy:aevum</code> regenerates <code>src/contracts/</code> in both
          the frontend and the backend from one source, so an ABI change cannot
          land in one and not the other.
        </p>
      </>
    ),
  },

  {
    title: 'Concepts',
    brief: 'Invoices, burner wallets and API keys — the three objects the system is built from.',
    body: (
      <>
        <h3>Invoice</h3>
        <p>
          A request for payment from one wallet to another. The issuer is the{' '}
          <strong>creator</strong> and receives the funds; the named payer is the{' '}
          <strong>recipient</strong>. Only the named recipient can settle it — the
          contract enforces that, not the interface.
        </p>
        <ul>
          <li><strong>Single</strong> — one amount.</li>
          <li><strong>Itemized</strong> — up to 50 lines, payable individually or as a batch. Closes itself when the last line clears.</li>
          <li>Optional deadline. Once it passes the invoice can no longer be paid.</li>
          <li>Lifecycle: <code>PENDING → PAID | CANCELLED | EXPIRED</code>.</li>
        </ul>

        <h3>Burner wallet</h3>
        <p>
          A dedicated wallet whose key is encrypted at rest and used only to sign
          invoice transactions. Funded deliberately and kept apart from your main
          wallet, so automation never touches your real balance. Issuing an
          invoice needs the burner to hold gas; paying one does not.
        </p>

        <h3>API key</h3>
        <p>
          A bearer token scoped to one burner, carrying a per-invoice cap and a
          rolling daily cap. The plaintext is shown once; only its SHA-256 hash is
          stored. Caps are checked server-side, so they hold however the caller is
          prompted — and the same key works from Telegram, from Claude, or from
          your own script.
        </p>
      </>
    ),
  },

  {
    title: 'Architecture',
    brief: 'Four layers, and where each one stops and the next begins.',
    body: (
      <>
        <table>
          <thead><tr><th>Layer</th><th>Runs where</th><th>Owns</th></tr></thead>
          <tbody>
            <tr>
              <td><strong>Settlement</strong></td>
              <td>Aevum testnet</td>
              <td>InvoiceRouter and tUSD8. The truth: who issued what, to whom, for how much.</td>
            </tr>
            <tr>
              <td><strong>Indexing</strong></td>
              <td>PostgreSQL</td>
              <td>Turns raw logs into something queryable, and serves it back.</td>
            </tr>
            <tr>
              <td><strong>Automation</strong></td>
              <td>Burner + API keys</td>
              <td>Server-side signing for unattended work, bounded by caps.</td>
            </tr>
            <tr>
              <td><strong>Surfaces</strong></td>
              <td>Web · HTTP · MCP · Telegram</td>
              <td>One API, four clients, identical enforcement.</td>
            </tr>
          </tbody>
        </table>

        <h3>How a payment travels</h3>
        <pre><code>{`payer signs an EIP-3009 authorization  (no gas, no transaction)
   └─▶ relayer submits payWithAuthorization
         └─▶ tUSD8 verifies the signer is the named recipient
               └─▶ funds: payer → router → issuer   (same call)
                     └─▶ InvoicePaid event
                           └─▶ indexer writes the row
                                 └─▶ Telegram alert · API · MCP`}</code></pre>

        <p>
          The relayer is a postman, not a custodian. It cannot redirect a payment,
          change an amount, or settle an invoice nobody signed for — the worst it
          can do is decline to send.
        </p>
      </>
    ),
  },

  {
    title: 'Settlement rails',
    brief: 'Three ways to pay the same invoice — and why the gasless one cannot be gamed.',
    body: (
      <>
        <table>
          <thead>
            <tr><th>Rail</th><th>Payer signs</th><th>Payer pays gas</th><th>Prior approval</th></tr>
          </thead>
          <tbody>
            <tr><td><strong>Direct</strong></td><td>the transaction</td><td>yes</td><td>yes</td></tr>
            <tr><td><strong>Permit</strong> (EIP-2612)</td><td>an off-chain message</td><td>no</td><td>no</td></tr>
            <tr><td><strong>Gasless</strong> (EIP-3009)</td><td>an off-chain message</td><td><strong>no</strong></td><td>no</td></tr>
          </tbody>
        </table>

        <h3>Why the gasless rail is safe</h3>
        <p>
          Neither signature rail consults the transaction sender for authority.
          tUSD8 recovers the signer from the signature and reverts unless it is the
          named invoice recipient, so a relayer can submit a payment but cannot
          redirect it, change the amount, or replay it.
        </p>
        <p>
          Funds take two hops — payer → router → issuer — because tUSD8 requires
          the recipient of an EIP-3009 transfer to be the contract that submitted
          it. That constraint is what makes the authorization front-run proof: it
          can only ever be redeemed by the router, which holds no balance across
          transactions.
        </p>

        <h3>Replay is blocked twice</h3>
        <p>
          The token burns the nonce on use, and the line item is marked paid in the
          same transaction. A signature is bound to an exact amount and an exact
          contract, so it cannot be replayed against a different invoice either.
        </p>
      </>
    ),
  },

  {
    title: 'Contracts',
    brief: 'InvoiceRouter in detail — storage, events, and what is deliberately absent.',
    body: (
      <>
        <p>
          One contract, no proxy, no admin. <code>InvoiceRouter is ReentrancyGuard</code>
          and nothing else — there is no owner, no upgrade path and no privileged
          role, which means the deploying account has no special powers after
          deployment.
        </p>

        <h3>What it stores</h3>
        <ul>
          <li><strong>Invoice</strong> — creator, recipient, kind, status, amounts, deadlines, title and memo.</li>
          <li><strong>InvoiceItem</strong> — description, amount, and who settled it with which rail.</li>
          <li>Per-address lists of created and received invoices, paginated on-chain so a client can page without an indexer.</li>
        </ul>

        <h3>What it emits</h3>
        <pre><code>{`SingleInvoiceCreated(bytes32, address, address, uint256, uint256, string)
MultiInvoiceCreated (bytes32, address, address, uint256, uint256, uint256, string)
InvoiceItemPaid     (bytes32, uint256, address, uint256, uint8, uint256)
InvoicePaid         (bytes32, address, uint256, uint256)
InvoiceCancelled    (bytes32, address)
InvoiceExpired      (bytes32)`}</code></pre>

        <p>
          Amounts are public on this chain, so they are emitted in the events. That
          is what makes the indexer cheap: rendering an invoice needs no contract
          calls at all, which matters when there is one public RPC.
        </p>

        <h3>Deliberate limits</h3>
        <ul>
          <li>Testnet only, and unaudited.</li>
          <li>The explorer's source verifier is not working yet — verify by rebuilding from the stated compiler settings.</li>
          <li>The relayer is one service with one funded key: a courier, not a custodian, but a single point of availability.</li>
          <li><code>eth_getLogs</code> is capped at 1,000 blocks on Aevum, so the indexer reads in chunks and persists a cursor.</li>
        </ul>

        <p>
          <a href={explorerAddress(INVOICE_ROUTER_ADDRESS)} target="_blank" rel="noreferrer">
            InvoiceRouter on the explorer
          </a>
        </p>
      </>
    ),
  },

  {
    title: 'Security model',
    brief: 'AES-256-GCM at rest, hard caps at runtime, and two kill switches.',
    body: (
      <>
        <h3>Two encrypted blobs, one key</h3>
        <p>
          A burner's private key is stored twice, and the difference is the whole
          model:
        </p>
        <ul>
          <li>
            <strong>encryptedKeyUser</strong> — produced in your browser with your
            password (PBKDF2-SHA256, 600k iterations → AES-256-GCM). Opaque to the
            server. This is the recovery copy.
          </li>
          <li>
            <strong>encryptedKeyServer</strong> — produced by the server under{' '}
            <code>BURNER_WRAPPING_KEY</code> with AES-256-GCM. This is what signs for
            automation. Nulling it is the kill switch.
          </li>
        </ul>

        <h3>Why the caps are real</h3>
        <p>
          Limits are enforced against a SHA-256 key hash and a rolling daily
          counter. They do not live in a prompt or a tool description, so a
          confused, injected or compromised agent hits exactly the same wall as an
          honest one. An itemized invoice is charged against its total, not per
          line — otherwise five hundred small lines would walk past a 500 limit.
        </p>

        <h3>Two kill switches</h3>
        <ul>
          <li><strong>Revoke a key</strong> — takes effect on the very next call.</li>
          <li>
            <strong>Disable automation</strong> — deletes the server's signing copy
            outright. The server physically cannot sign again until it is rebuilt
            with your password, and your browser-side backup survives throughout.
          </li>
        </ul>

        <h3>Wallet ownership</h3>
        <p>
          Dashboard routes that touch key material require a signature over a
          one-shot challenge. Knowing an address is not enough to act on it, and
          the proof is bound to the address being acted on so it cannot be
          redirected.
        </p>

        <h3>What is audited</h3>
        <p>
          Every automation action — allowed <em>or refused</em> — is written to{' '}
          <code>AgentAction</code> and mirrored to Telegram. The refusals are what
          make "it cannot overspend" checkable rather than merely asserted.
        </p>
      </>
    ),
  },

  {
    title: 'Backend & data',
    brief: 'The service structure, the indexer, and the shape of the database.',
    body: (
      <>
        <h3>Structure</h3>
        <pre><code>{`backend/src/
├── api/        invoices · dashboard · relay · burner · telegram · public
├── chain/      client (retry, circuit breaker) · indexer
├── bot/        Telegram — index · commands · notifier
├── mcp/        the MCP server and its tools
├── relayer/    EIP-3009 and EIP-2612 submission
├── db/         Prisma client
└── lib/        burnerCrypto · burnerSigner · apiKeyAuth · walletAuth
                revert decoding · money · logger`}</code></pre>

        <h3>The indexer</h3>
        <p>
          A polling indexer with a persisted cursor. Aevum rejects any{' '}
          <code>eth_getLogs</code> span wider than 1,000 blocks, so it reads in
          chunks of 900 and saves the cursor only after a chunk fully applies — a
          failure mid-backfill resumes rather than restarting. The initial
          backfill of ~230k blocks takes well under a minute.
        </p>
        <p>
          Amounts are emitted in events, so the indexer needs almost no contract
          calls: only <code>memo</code>, which is not emitted, and the line items of
          an itemized invoice, both read once at creation.
        </p>

        <h3>Read-your-own-writes</h3>
        <p>
          Creating an invoice writes the row itself rather than leaving it to the
          indexer. Without that, "create an invoice, then read it back" returns 404
          for a whole poll cycle, which reads exactly like the create having
          failed. Both paths share one module so the row is built the same way
          whoever writes it.
        </p>

        <h3>Data model</h3>
        <ul>
          <li><code>Invoice</code>, <code>InvoiceItem</code> — the indexed ledger</li>
          <li><code>IndexerCursor</code> — last processed block per stream</li>
          <li><code>BurnerWallet</code> — the two encrypted key blobs</li>
          <li><code>ApiKey</code> — hashed key, caps, rolling daily usage</li>
          <li><code>AgentAction</code> — append-only audit trail</li>
          <li><code>TelegramLink</code>, <code>TelegramCode</code>, <code>AuthNonce</code></li>
        </ul>

        <p>
          Amounts are stored as strings of raw 6-decimal integers. That survives a
          JSON round-trip past 2<sup>53</sup>; the cost is that Prisma cannot
          aggregate them, so totals are computed in code.
        </p>
      </>
    ),
  },

  {
    title: 'Burner & API keys',
    brief: 'Creating the signing wallet, issuing capped keys, and getting your funds back.',
    body: (
      <>
        <h3>Creating a burner</h3>
        <ol>
          <li>Open the app → Automation → Wallet.</li>
          <li>Create a new burner and choose a password.</li>
          <li>The key is generated in your browser and encrypted there before anything is stored.</li>
          <li>Save the backup shown to you — it appears once.</li>
        </ol>
        <p>
          Already have one? <strong>Recover by private key</strong> pastes it back
          under management and rebuilds the server's signing copy.
        </p>

        <h3>Issuing a key</h3>
        <p>
          Keys are not app-specific. The same token works from Telegram, from
          Claude, or from any script — all of them hit the identical enforcement.
          Each carries two limits:
        </p>
        <ul>
          <li><strong>Per invoice</strong> — the most any single invoice may be.</li>
          <li><strong>Per day</strong> — the most all actions may total in 24 hours.</li>
        </ul>

        <h3>Custody</h3>
        <pre><code>{`node scripts/recover-burner.js --to 0xYourAddress --all --dry-run
node scripts/recover-burner.js --to 0xYourAddress --all`}</code></pre>
        <p>
          Sweeps tUSD8 and remaining gas back to an address you control. From the
          app you can fund the burner, sweep it, freeze automation, and recover the
          private key with your password.
        </p>
      </>
    ),
  },

  {
    title: 'Claude MCP',
    brief: 'Connect once from the app, then transact from Claude.',
    body: (
      <>
        <p>
          INVOXEL exposes nine tools over the Model Context Protocol. You do not
          hand-edit a config file: the app issues a connection link, you paste it
          into Claude, and the status turns live once Claude reaches the endpoint.
        </p>

        <h3>Connecting</h3>
        <ol>
          <li>Open Tools → Claude MCP and press <strong>Connect</strong>.</li>
          <li>Copy the generated link.</li>
          <li>Paste it into Claude's connector settings.</li>
          <li>Claude redirects back to the app, which then shows <strong>Connected</strong>.</li>
        </ol>

        <p>
          The link carries a scoped credential bound to your burner and its caps.
          Nothing else about your account is exposed to the model.
        </p>

        <h3>The tools</h3>
        <table>
          <thead><tr><th>Tool</th><th>Effect</th></tr></thead>
          <tbody>
            <tr><td><code>list_invoices</code></td><td>read — filter by role and status</td></tr>
            <tr><td><code>get_invoice</code></td><td>read — full detail with line items</td></tr>
            <tr><td><code>get_balance</code></td><td>read — balances and remaining allowance</td></tr>
            <tr><td><code>get_summary</code></td><td>read — counts, settlement rate, recent actions</td></tr>
            <tr><td><code>quote_payment</code></td><td>read — what a payment would cost</td></tr>
            <tr><td><code>create_invoice</code></td><td>capped write</td></tr>
            <tr><td><code>create_itemized_invoice</code></td><td>capped write, on the total</td></tr>
            <tr><td><code>pay_invoice</code></td><td>capped write, gasless</td></tr>
            <tr><td><code>cancel_invoice</code></td><td>no spend</td></tr>
          </tbody>
        </table>

        <h3>How failures read</h3>
        <p>
          Each refusal says what did <em>not</em> happen — "nothing was created or
          paid" — and what would change it. An agent that cannot tell a block from
          a partial success retries blindly, which on a spending tool is the
          failure that matters.
        </p>
      </>
    ),
  },

  {
    title: 'Telegram',
    brief: 'Fourteen commands to create and settle invoices, plus the automation audit trail.',
    body: (
      <>
        <p>
          The bot is another client of the same API — there is no privileged path,
          so it cannot do anything the caps do not allow. It checks for a linked
          wallet and a registered API key before acting.
        </p>

        <h3>Acting in chat</h3>
        <pre><code>{`/create 25 0xRecipient… Consulting — November
/pay 0x…
/confirmpay 0x…
/cancel 0x…
/invoices [status]        /status ID
/balance                  /actions`}</code></pre>

        <p>
          <code>/pay</code> and <code>/confirmpay</code> are two steps on purpose. A
          chat message that spends money the moment it is typed is a bad habit to
          build, even on a testnet.
        </p>

        <h3>Notifications</h3>
        <ul>
          <li><code>invoicePaid</code> — an invoice you issued is settled</li>
          <li><code>invoiceReceived</code> — you are named on a new invoice</li>
          <li><code>invoiceCancelled</code> · <code>invoiceExpired</code></li>
          <li><code>agentAction</code> — every automation action, refusals included</li>
        </ul>

        <p>
          Linking is asymmetric: the dashboard issues a one-time code that needs a
          signed wallet proof, and the chat side only has to type six characters.
          Notifications are best-effort — a Telegram outage logs a warning and
          carries on, because the payment already settled.
        </p>
      </>
    ),
  },

  {
    title: 'HTTP API',
    brief: 'The REST surface everything else is built on, and how it reports failure.',
    body: (
      <>
        <p>
          Agent routes authenticate with <code>Authorization: Bearer ivx_live_…</code>.
        </p>

        <pre><code>{`GET  /api/public/me                 key validity, caps, allowance
GET  /api/public/balance            burner tUSD8 and tQDAY
GET  /api/public/invoices           list, filter by status, search with ?q=
GET  /api/public/invoices/:id       detail with line items
POST /api/public/invoices           create a single invoice
POST /api/public/invoices/itemized  create an itemized invoice
POST /api/public/invoices/:id/pay   settle gaslessly
POST /api/public/invoices/:id/cancel
GET  /api/public/actions            audit trail, denials included`}</code></pre>

        <h3>Errors</h3>
        <p>
          Contract reverts are translated into status codes and sentences rather
          than surfaced as raw ABI output. <code>ItemAlreadyPaid</code> becomes{' '}
          <code>409 ITEM_ALREADY_PAID</code>, not a twenty-line stack trace.
        </p>
        <pre><code>{`{ "error": "Per-invoice cap is 500 tUSD8, requested 750",
  "code":  "OVER_PER_INVOICE_CAP" }`}</code></pre>
      </>
    ),
  },

  {
    title: 'Network',
    brief: 'Chain parameters, and the one deployment trap worth knowing before you compile.',
    body: (
      <>
        <table>
          <thead><tr><th>Parameter</th><th>Value</th></tr></thead>
          <tbody>
            <tr><td>Chain</td><td>QDay Aevum Testnet · 44005 (0xabe5)</td></tr>
            <tr><td>RPC</td><td><code>https://rpc-test.qday.info</code></td></tr>
            <tr><td>Explorer</td><td><code>https://explorer-test.qday.info</code></td></tr>
            <tr><td>Gas token</td><td>tQDAY (18 dp)</td></tr>
            <tr>
              <td>Stablecoin</td>
              <td>
                <a href={explorerAddress(TUSD8_ADDRESS)} target="_blank" rel="noreferrer">tUSD8</a> (6 dp)
              </td>
            </tr>
            <tr>
              <td>Router</td>
              <td>
                <a href={explorerAddress(INVOICE_ROUTER_ADDRESS)} target="_blank" rel="noreferrer">
                  InvoiceRouter
                </a>
              </td>
            </tr>
            <tr><td>EVM target</td><td><strong>Shanghai</strong> — no Cancun opcodes</td></tr>
            <tr><td><code>eth_getLogs</code></td><td>hard cap 1,000 blocks</td></tr>
          </tbody>
        </table>

        <h3>The deployment trap</h3>
        <p>
          Local Hardhat runs Cancun, and solc targets Cancun by default. Bytecode
          that misbehaves on Aevum therefore passes every local test and only fails
          when it is deployed. <code>npm test</code> runs an opcode walker over the
          compiled output to catch it before you spend the gas.
        </p>

        <p>
          The same applies to dependencies: OpenZeppelin is pinned to 5.1.0 because
          later releases use <code>mcopy</code> and will not compile for Shanghai
          at all.
        </p>
      </>
    ),
  },
];

export default function Docs() {
  const [index, setIndex] = useState(0);
  const [direction, setDirection] = useState('next');

  /**
   * The page-turn animation is attached to the content element's `key`, so
   * changing the chapter remounts it and the animation runs on its own.
   */
  const turn = useCallback((next, dir) => {
    if (next === index) return;
    setDirection(dir);
    setIndex(next);
  }, [index]);

  useEffect(() => {
    const onKey = (e) => {
      if (e.key === 'ArrowRight' && index < CHAPTERS.length - 1) turn(index + 1, 'next');
      if (e.key === 'ArrowLeft' && index > 0) turn(index - 1, 'prev');
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [index, turn]);

  const chapter = CHAPTERS[index];
  const isFirst = index === 0;
  const isLast = index === CHAPTERS.length - 1;

  return (
    <>
      <section className="mx-auto w-full max-w-6xl px-6 pb-8 pt-[136px]">
        <Reveal>
          <div className="flex flex-wrap items-end justify-between gap-6">
            <div>
              <p className="eyebrow mb-4">Documentation</p>
              <h1 className="display max-w-3xl text-[clamp(2.3rem,5.2vw,3.55rem)] text-ink">
                Everything you need to build on INVOXEL.
              </h1>
              <p className="lede mt-6 max-w-2xl">
                {CHAPTERS.length} chapters. Turn the page with the corner, the arrows
                below, or your keyboard's left and right keys.
              </p>
            </div>
          </div>

          <p className="mt-6 text-[12px] text-quiet">
            Choose a chapter below — the top navigation already carries you to the
            Protocol and into the app.
          </p>
        </Reveal>
      </section>

      {/* ── Chapter tabs, pinned above the book ─────────────────────────── */}
      <nav
        aria-label="Documentation chapters"
        className="sticky top-[72px] z-30 -mx-6 mb-8 border-y border-line bg-canvas/92 px-6 py-3 backdrop-blur-md"
      >
        <div className="mx-auto flex w-full max-w-6xl gap-1 overflow-x-auto pb-1">
          {CHAPTERS.map((c, i) => (
            <button
              key={c.title}
              type="button"
              onClick={() => turn(i, i > index ? 'next' : 'prev')}
              aria-current={i === index ? 'page' : undefined}
              className={`shrink-0 rounded-full px-4 py-2 text-[12px] whitespace-nowrap transition-colors ${
                i === index
                  ? 'bg-accent text-accent-ink'
                  : 'text-quiet hover:bg-inset hover:text-ink'
              }`}
            >
              <span className="mr-2 font-mono text-[10px] opacity-70">
                {String(i + 1).padStart(2, '0')}
              </span>
              {c.title}
            </button>
          ))}
        </div>
      </nav>

      <section className="mx-auto w-full max-w-6xl px-6 pb-8">
        <Reveal>
          <div className="book">
            <div className="book-spread">
              <aside className="book-page-left">
                <div>
                  <p className="book-chapter-no">
                    Chapter {String(index + 1).padStart(2, '0')} of{' '}
                    {String(CHAPTERS.length).padStart(2, '0')}
                  </p>
                  <h2 className="book-chapter-title mt-6">{chapter.title}</h2>
                  <p className="book-brief mt-6">{chapter.brief}</p>
                </div>

                <p className="mt-10 font-mono text-[10px] uppercase tracking-[0.18em] text-quiet">
                  INVOXEL · Documentation
                </p>
              </aside>

              <section className="book-page-right">
                <div
                  key={index}
                  className={direction === 'next' ? 'book-page' : 'book-page--back'}
                >
                  <div className="prose-docs">{chapter.body}</div>
                </div>

                {!isLast && (
                  <button
                    type="button"
                    className="book-corner"
                    aria-label="Turn the page"
                    onClick={() => turn(index + 1, 'next')}
                  />
                )}
              </section>
            </div>
          </div>
        </Reveal>

        <div className="mx-auto mt-6 flex max-w-[1060px] items-center justify-between gap-4">
          <button
            type="button"
            className="btn-ghost"
            disabled={isFirst}
            onClick={() => turn(index - 1, 'prev')}
          >
            <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden>
              <path d="M13 8H3M7 4L3 8l4 4" stroke="currentColor" strokeWidth="1.7"
                    strokeLinecap="round" strokeLinejoin="round" />
            </svg>
            Previous
          </button>

          <div className="flex items-center gap-1.5">
            {CHAPTERS.map((c, i) => (
              <button
                key={c.title}
                type="button"
                aria-label={`Go to ${c.title}`}
                onClick={() => turn(i, i > index ? 'next' : 'prev')}
                className={`h-1.5 rounded-full transition-all duration-300 ${
                  i === index ? 'w-8 bg-accent' : 'w-3 bg-line-strong hover:bg-accent/50'
                }`}
              />
            ))}
          </div>

          {isLast ? (
            <Link to="/app/dashboard" className="btn-primary">
              Open the app
              <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden>
                <path d="M3 8h10M9 4l4 4-4 4" stroke="currentColor" strokeWidth="1.7"
                      strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </Link>
          ) : (
            <button type="button" className="btn-primary" onClick={() => turn(index + 1, 'next')}>
              Next
              <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden>
                <path d="M3 8h10M9 4l4 4-4 4" stroke="currentColor" strokeWidth="1.7"
                      strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </button>
          )}
        </div>
      </section>
    </>
  );
}
