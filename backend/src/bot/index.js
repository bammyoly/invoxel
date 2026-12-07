import { Bot } from 'node-telegram-bot-api';
import { run } from 'node-telegram-bot-api/node';
import { config } from '../config.js';
import { createLogger } from '../lib/logger.js';
import { runCommand } from './commands.js';
import { setBot } from './notifier.js';

const log = createLogger('bot');

let bot = null;

/**
 * Telegram bot, long-polling.
 *
 * Polling rather than a webhook: this service sits behind a proxy and has no
 * stable public URL to register, and polling recovers from a restart on its own.
 *
 * Telegram doubles as the audit channel — it reports what automation has done,
 * including what it was refused — so it runs whenever the API does.
 */

/** Telegram caps messages at 4096 characters; split on a line boundary. */
function chunk(text, limit = 4000) {
  if (text.length <= limit) return [text];

  const out = [];
  let current = '';
  for (const line of text.split('\n')) {
    if (current.length + line.length + 1 > limit) {
      out.push(current);
      current = line;
    } else {
      current += (current ? '\n' : '') + line;
    }
  }
  if (current) out.push(current);
  return out;
}

/**
 * Parse "/command@botname arg arg" into a command and its arguments.
 *
 * The @botname suffix is appended in group chats so the right bot answers.
 * Without stripping it, "/start@invoxel_bot" would not match "start".
 */
function parseMessage(text) {
  const match = /^\/([a-zA-Z0-9_]+)(?:@\w+)?(?:\s+([\s\S]*))?$/.exec((text ?? '').trim());
  if (!match) return null;

  const name = match[1].toLowerCase();
  const rest = (match[2] ?? '').trim();
  return { name, args: rest ? rest.split(/\s+/) : [] };
}

/** Reply in chunks, tolerating HTML that Telegram rejects. */
async function safeReply(ctx, text) {
  for (const part of chunk(text)) {
    try {
      await ctx.reply({
        text: part,
        parse_mode: 'HTML',
        link_preview_options: { is_disabled: true },
      });
    } catch (e) {
      // A message our own escaping broke is our problem to log, and worth one
      // retry in plain text so the user still gets an answer.
      log.error(`sendMessage failed: ${e.message}`);
      try {
        await ctx.reply({ text: part.replace(/<[^>]+>/g, '') });
      } catch {
        /* give up on this part */
      }
    }
  }
}

const MENU = [
  { command: 'start', description: 'Welcome and getting started' },
  { command: 'link', description: 'Link your wallet with a code' },
  { command: 'apikey', description: 'Register an API key' },
  { command: 'balance', description: 'tUSD8 and tQDAY balances' },
  { command: 'invoices', description: 'Recent invoices' },
  { command: 'status', description: 'Detail for one invoice' },
  { command: 'create', description: 'Issue an invoice' },
  { command: 'pay', description: 'Review an invoice before paying' },
  { command: 'confirmpay', description: 'Pay the invoice you reviewed' },
  { command: 'cancel', description: 'Cancel an invoice you issued' },
  { command: 'actions', description: 'What automation has done' },
  { command: 'alerts', description: 'Turn notifications on or off' },
  { command: 'mute', description: 'Silence notifications for a while' },
  { command: 'unlink', description: 'Disconnect this wallet' },
];

export function startBot() {
  if (!config.ENABLE_BOT) {
    log.warn('bot disabled (ENABLE_BOT=false)');
    return null;
  }
  if (!config.BOT_TOKEN) {
    log.warn('no BOT_TOKEN configured — Telegram is off');
    return null;
  }

  bot = new Bot(config.BOT_TOKEN);

  // Let the notifier reach Telegram for indexer and automation events.
  setBot(bot);

  // Last-resort error handler — a throw in one command must not take the bot
  // down or leave the user waiting.
  bot.catch((err, ctx) => {
    log.error(`unhandled in ${ctx?.message?.text ?? 'update'}: ${err.stack || err.message}`);
    safeReply(ctx, 'Something went wrong handling that. The error has been logged.').catch(() => {});
  });

  // Single dispatcher: commands live in a plain map, so one handler keeps the
  // parsing rules in one place instead of duplicated across fourteen methods.
  bot.on('message', async (ctx) => {
    const message = ctx.message;
    if (!message?.text) return;
    // Direct messages only. In groups the wallet-scoped commands would be
    // ambiguous about whose invoice they mean.
    if (ctx.chat?.type !== 'private') return;

    const parsed = parseMessage(message.text);
    if (!parsed) {
      return safeReply(ctx, 'Send <code>/help</code> to see what I can do.');
    }

    log.info(`/${parsed.name} from ${message.from?.username ?? message.chat?.id}`);
    const reply = await runCommand(parsed.name, message, parsed.args);
    if (reply) await safeReply(ctx, reply);
  });

  // Wire the command list Telegram shows as hints above the composer.
  bot.api
    .setMyCommands({ commands: MENU })
    .then(() => log.info(`@${config.BOT_USERNAME} ready with ${MENU.length} commands`))
    .catch((e) => log.warn(`setMyCommands: ${e.message}`));

  // run() starts polling and wires SIGINT/SIGTERM to a clean stop.
  run(bot).catch((e) => {
    const msg = String(e?.message ?? e);

    // Telegram serves getUpdates to exactly one long-poller. When a second
    // instance starts — a local dev server while a deployment is up, say —
    // Telegram answers one of them 409, and from then on each message is
    // delivered to whichever poller happens to be connected. Codes created in
    // one database then arrive at the other and report "invalid or expired",
    // which looks like a broken feature rather than two processes fighting.
    // Say what it actually is.
    if (e?.response?.statusCode === 409 || /conflict|other getUpdates/i.test(msg)) {
      log.error(
        'Telegram reports another bot instance is already polling (HTTP 409). ' +
          'Only one process may run this BOT_TOKEN. Stop the other one — if you ' +
          'are running `npm run dev` locally, do not also leave a deployed ' +
          'instance running, or `/link` codes will be read against the wrong database.'
      );
    } else {
      log.error(`polling stopped: ${msg}`);
    }
  });

  log.info('bot starting (long polling)');
  return bot;
}

export function stopBot() {
  if (bot) {
    try {
      bot.stop();
    } catch (e) {
      log.warn(`stop: ${e.message}`);
    }
    bot = null;
    setBot(null);
    log.info('stopped');
  }
}

export function getTelegramBot() {
  return bot;
}
