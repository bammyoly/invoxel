const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 };
const threshold = LEVELS[process.env.LOG_LEVEL] ?? LEVELS.info;

const COLOR = {
  debug: '\x1b[90m',
  info: '\x1b[36m',
  warn: '\x1b[33m',
  error: '\x1b[31m',
};
const RESET = '\x1b[0m';

/**
 * Redact secrets without destroying the log.
 *
 * A blanket 64-hex rule also eats invoice ids, tx hashes and EIP-3009 nonces —
 * all public values we very much want to read. So redaction is keyed on a
 * secret-ish label immediately preceding the value, plus api-key prefixes.
 */
const SECRET_LABELLED =
  /\b(private[_-]?key|deployer[_-]?key|relayer[_-]?key|wrapping[_-]?key|bot[_-]?token|api[_-]?key|secret|password|authorization|bearer)\b(\s*[=:]\s*|\s+)(0x)?[A-Za-z0-9+/=_-]{16,}/gi;

/**
 * Telegram bot tokens are self-describing — a numeric bot id, a colon, then a
 * 35-character secret. They are greppable on sight, and unlike a generic hex
 * string they cannot be confused with a tx hash or an invoice id, so matching
 * them costs nothing in log legibility.
 */
const TELEGRAM_TOKEN = /\b\d{6,}:[A-Za-z0-9_-]{30,}\b/g;

function scrub(value) {
  if (typeof value !== 'string') return value;
  return value
    .replace(TELEGRAM_TOKEN, '<redacted-bot-token>')
    .replace(SECRET_LABELLED, (_m, label, sep) => `${label}${sep}<redacted>`)
    // API keys carry their own prefix, so they are safe to match on sight.
    .replace(/\bivx_live_[A-Za-z0-9]+/g, 'ivx_live_<redacted>')
    // Credentials embedded in a connection string or RPC URL.
    .replace(/(\/\/[^:/@\s]+:)[^@\s]+@/g, '$1<redacted>@');
}

function emit(level, scope, message, extra) {
  if (LEVELS[level] < threshold) return;
  const ts = new Date().toISOString().slice(11, 23);
  const tag = `${COLOR[level]}${level.toUpperCase().padEnd(5)}${RESET}`;
  const line = `${ts} ${tag} [${scope}] ${scrub(message)}`;
  const fn = level === 'error' ? console.error : level === 'warn' ? console.warn : console.log;
  if (extra !== undefined) fn(line, extra);
  else fn(line);
}

export function createLogger(scope) {
  return {
    debug: (m, e) => emit('debug', scope, m, e),
    info: (m, e) => emit('info', scope, m, e),
    warn: (m, e) => emit('warn', scope, m, e),
    error: (m, e) => emit('error', scope, m, e),
  };
}
