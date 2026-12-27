import { hashToken } from '../lib/security.mjs';
import { HttpError } from '../lib/http-error.mjs';
import { say } from '../messages/index.mjs';

const WINDOW_MS = 15 * 60000;
const LIMIT = 20;
const ANONYMOUS_LIMIT = 100;
const MAX_KEYS = 10000;

/* At most 20 attempts per route, address and account in 15 minutes. Without a session the account
   is only known when signing in, and one address gets 100 attempts per route over all accounts. */
export function createThrottle({ now = Date.now } = {}) {
  const attempts = new Map();
  const refuse = () => new HttpError(429, 'too_many', say('error.tooMany'));
  function count(id, limit) {
    let item = attempts.get(id);
    if (!item || item.until < now()) item = { count: 0, until: now() + WINDOW_MS };
    attempts.set(id, item);
    if (++item.count > limit) throw refuse();
  }
  return (req, res, next) => {
    // Any other field of the request is the caller's choice and would give a fresh allowance.
    const email = req.route.path === '/api/login' ? req.body?.email : null;
    const identity = req.user?.id || (typeof email === 'string' ? email.toLowerCase() : '');
    const address = `${req.route.path}:${req.ip}`;
    if (attempts.size > MAX_KEYS) {
      for (const [key, value] of attempts) if (value.until < now()) attempts.delete(key);
      if (attempts.size > MAX_KEYS) throw refuse();
    }
    // Counted first: a refused address must not go on adding accounts to the table.
    if (!req.user) count(address, ANONYMOUS_LIMIT);
    count(`${address}:${hashToken(identity)}`, LIMIT);
    next();
  };
}
