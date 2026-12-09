import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import { formatEther } from 'viem';

import { config } from './config.js';
import { createLogger } from './lib/logger.js';
import { ApiError } from './lib/errors.js';
import { jsonSafe } from './lib/money.js';
import { prisma } from './db/client.js';
import { startIndexer, stopIndexer } from './chain/indexer.js';
import { relayerBalance, relayerStatus } from './relayer/index.js';
import { api } from './api/index.js';
import { mcpRouter as mcpApiRouter } from './api/mcp.js';
import { mcpRouter as mcpTransportRouter, closeMcpSessions } from './mcp/http.js';
import { buildAuthRouter } from './mcp/authRoutes.js';
import { startBot, stopBot } from './bot/index.js';

const log = createLogger('server');

const app = express();

app.set('trust proxy', 1);

app.use(helmet({ crossOriginResourcePolicy: { policy: 'cross-origin' } }));
app.use(
  cors({
    origin: config.isProd ? [config.FRONTEND_URL] : true,
    methods: ['GET', 'POST', 'PATCH', 'DELETE'],
  })
);
// Mounted BEFORE express.json() so the MCP transport can read its own request
// body. The SDK does not reliably receive a pre-parsed body through Express
// middleware, and a consumed stream is what produced "Parse error" on
// perfectly valid JSON-RPC.
app.use('/mcp', mcpTransportRouter);

app.use(express.json({ limit: '256kb' }));

// Request log, skipping the health probe so it doesn't drown the output.
app.use((req, res, next) => {
  if (req.path === '/api/health') return next();
  const started = Date.now();
  res.on('finish', () => {
    const line = `${req.method} ${req.originalUrl} ${res.statusCode} ${Date.now() - started}ms`;
    if (res.statusCode >= 500) log.error(line);
    else if (res.statusCode >= 400) log.warn(line);
    else log.info(line);
  });
  next();
});

// BigInt is not JSON-serialisable and throws inside res.json — normalise once
// here rather than remembering to stringify at every call site.
//
// Scoped to /api. Wrapping res.json globally reaches into routes owned by the
// MCP SDK as well, and jsonSafe(undefined) turns a deliberate empty response
// into nothing at all — which is how dynamic client registration came back
// 201 with a zero-byte body.
app.use('/api', (_req, res, next) => {
  const original = res.json.bind(res);
  res.json = (body) => original(jsonSafe(body));
  next();
});

app.use('/api', api);

// Connector setup lives under /api; the transport itself is at the root path
// so the link Claude receives reads as a server address rather than an API
// endpoint.
app.use('/api/mcp', mcpApiRouter);

// OAuth 2.1 for the Claude connector: metadata, client registration,
// authorize, token, revoke, plus the approval page. These live at the
// well-known paths the spec defines, which is where Claude looks for them.
app.use(buildAuthRouter());

// The service is an API, so the root has nothing to render — but answering a
// bare 404 there leaves anyone opening the address with no idea what they are
// looking at or where the real entry points are. Say what this is, and point
// at the two things that are actually useful to hit first.
app.get('/', (_req, res) => {
  res.json({
    service: 'INVOXEL API',
    endpoints: {
      health: '/api/health',
      stats: '/api/stats',
      invoices: '/api/public/invoices',
      mcp: '/api/mcp',
    },
    note: 'This is the REST API. The app UI is the frontend dev server.',
  });
});

app.use((req, res) => {
  res.status(404).json({ error: `No route for ${req.method} ${req.path}`, code: 'NOT_FOUND' });
});

app.use((err, _req, res, _next) => {
  if (err instanceof ApiError) {
    return res.status(err.status).json({ error: err.message, code: err.code });
  }
  // Zod throws when .parse is used directly in a route.
  if (err?.name === 'ZodError') {
    return res.status(400).json({
      error: err.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '),
      code: 'BAD_REQUEST',
    });
  }
  log.error(`unhandled: ${err.stack || err.message}`);
  res.status(500).json({
    error: config.isProd ? 'Internal server error' : err.message,
    code: 'SERVER_ERROR',
  });
});

async function main() {
  await prisma.$connect();
  log.info('database connected');

  const relay = relayerStatus();
  if (relay.enabled) {
    const bal = await relayerBalance().catch(() => null);
    log.info(`relayer ${relay.address} — ${bal === null ? 'balance unknown' : `${formatEther(bal)} tQDAY`}`);
    if (bal !== null && bal < 10n ** 16n) {
      log.warn('relayer balance is low — gasless payments will start failing');
    }
  } else {
    log.warn('relayer disabled — gasless and permit rails unavailable via API');
  }

  const server = app.listen(config.PORT, '0.0.0.0', () => {
    log.info(`listening on http://0.0.0.0:${config.PORT}`);
    log.info(`router ${config.contracts.invoiceRouter} on chain ${config.CHAIN_ID}`);
  });

  await startIndexer();

  // Last: the bot calls back into this server, so the API must be accepting
  // connections before it can do anything useful.
  startBot();

  const shutdown = async (signal) => {
    log.info(`${signal} — shutting down`);
    closeMcpSessions();
    stopBot();
    stopIndexer();
    server.close();
    await prisma.$disconnect();
    process.exit(0);
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

main().catch((e) => {
  log.error(`failed to start: ${e.stack || e.message}`);
  process.exit(1);
});
