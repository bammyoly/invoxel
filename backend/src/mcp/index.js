#!/usr/bin/env node
/**
 * INVOXEL MCP server.
 *
 * A stdio transport: Claude Desktop spawns this process and speaks JSON-RPC on
 * its stdin/stdout. That has one hard consequence — **stdout is the protocol**,
 * so nothing may ever be written to it except protocol messages. All
 * diagnostics go to stderr, and the library itself is expected to do the same.
 * A stray console.log here silently breaks every tool call.
 *
 * Configuration is by environment, so a user can point one install at whatever
 * backend and key they have:
 *
 *   INVOXEL_API_URL  base URL of the INVOXEL API   (default http://127.0.0.1:$PORT)
 *   INVOXEL_API_KEY  Bearer key, an `ivx_live_…` string from the dashboard
 *
 * The key authorises *capped intent*, not signing authority. The burner's
 * private key never leaves the server it lives on — this process cannot sign
 * anything, it can only ask the API to act within the key's allowance.
 */
import { pathToFileURL } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { makeClient } from './client.js';
import { registerTools } from './tools.js';

/** stderr only — stdout belongs to the JSON-RPC channel. */
const log = (msg) => process.stderr.write(`[invoxel-mcp] ${msg}\n`);

// Resolved against the port the API actually binds, never a literal 3001.
//
// A host like Render assigns its own PORT, so a hardcoded fallback points the
// tools at a port nothing is listening on — every call then fails with a
// connection error rather than an answer, which is exactly what Claude reports
// back to the user. Note that config.js cannot be imported to read this: it
// calls process.exit on a partial environment, and this file also runs
// standalone with nothing but these two variables set.
const API_URL =
  process.env.INVOXEL_API_URL || `http://127.0.0.1:${process.env.PORT || 3001}`;
const API_KEY = process.env.INVOXEL_API_KEY || '';

function validateConfig() {
  if (!API_KEY) {
    log(
      'INVOXEL_API_KEY is not set.\n' +
        '  Create a key in the INVOXEL dashboard → Automation, then add it to\n' +
        '  your Claude config under "env". The key is shown once.'
    );
    process.exit(1);
  }
  if (!/^ivx_live_/.test(API_KEY)) {
    log('INVOXEL_API_KEY does not look like an INVOXEL key (expected the ivx_live_ prefix).');
    process.exit(1);
  }
}

/**
 * Build an MCP server bound to one API key.
 *
 * The key is a parameter rather than a constant so the same tool set can back
 * both transports: stdio for a local install, and streamable HTTP for a
 * connector link. One implementation, one set of caps, no chance of the two
 * drifting apart.
 */
export function createServer({ apiKey = API_KEY, baseUrl = API_URL } = {}) {
  const client = makeClient({ baseUrl, apiKey });

  const server = new McpServer({
    name: 'invoxel',
    version: '1.0.0',
  });

  // Caps and usage captured on read tools, so a later refusal can quote the
  // caller's real numbers instead of generic limits.
  const ctx = { client, lastCaps: null, lastUsage: null };

  registerTools(server, ctx);
  return { server, client, ctx };
}

async function main() {
  validateConfig();

  const { server, client } = createServer();

  // Surface a clear problem at startup rather than on the first tool call. If
  // the key is bad or the API is down, better to say so now than to make every
  // tool fail independently.
  try {
    const me = await client.me();
    log(`connected to ${API_URL}`);
    log(
      `key "${me.label ?? 'unlabelled'}" — cap ${me.cappedAt.perInvoice} tUSD8/invoice, ` +
        `${me.usage.usedToday}/${me.cappedAt.daily} tUSD8 used today`
    );
    if (me.usage.remainingToday <= 0) {
      log('warning: this key has no allowance left today');
    }
  } catch (e) {
    log(`could not verify the API key: ${e.message}`);
    log('the server will still start, but every tool call will fail until this is fixed');
  }

  const transport = new StdioServerTransport();
  await server.connect(transport);
  log('ready');
}

// A protocol error must not print a stack to stdout.
process.on('uncaughtException', (err) => {
  log(`uncaught: ${err.stack || err.message}`);
});

/**
 * Only boot when this file is the entry point.
 *
 * The HTTP transport imports `createServer` from here, and without this guard
 * that import would run the stdio main() too — which requires an
 * `INVOXEL_API_KEY` and exits the whole process when it is absent.
 */
// pathToFileURL rather than string concatenation: a symlinked entrypoint or a
// path with spaces would not compare equal to a hand-built file:// URL.
const isEntry =
  Boolean(process.argv[1]) && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isEntry) {
  main().catch((err) => {
    log(`failed to start: ${err.stack || err.message}`);
    process.exit(1);
  });
}
