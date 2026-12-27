import { randomBytes } from 'node:crypto';
import { COOKIE, LEGACY_COOKIE } from '../config/legacy.mjs';
import { hashToken } from '../lib/security.mjs';

const LIFETIME_MS = 7 * 86400000;

function tokens(req) {
  const cookies = (req.headers.cookie ?? '').split(';').map((value) => value.trim());
  return [COOKIE, LEGACY_COOKIE]
    .map((name) => cookies.find((value) => value.startsWith(`${name}=`))?.slice(name.length + 1))
    .filter(Boolean);
}

export function loadSession(db) {
  const find = db.prepare(
    `SELECT users.* FROM sessions JOIN users ON users.id=sessions.user_id
      WHERE sessions.token=? AND sessions.expires>? AND users.disabled=0`,
  );
  return (req, res, next) => {
    for (const token of tokens(req)) {
      req.user = find.get(hashToken(token), Date.now());
      if (req.user) break;
    }
    next();
  };
}

export function createSession(db, config, res, userId) {
  const token = randomBytes(32).toString('hex');
  db.prepare('INSERT INTO sessions VALUES(?,?,?)').run(
    hashToken(token),
    userId,
    Date.now() + LIFETIME_MS,
  );
  res.cookie(COOKIE, token, {
    httpOnly: true,
    sameSite: 'strict',
    secure: config.production,
    maxAge: LIFETIME_MS,
    path: '/',
  });
}

export function clearSessionCookies(res) {
  for (const name of [COOKIE, LEGACY_COOKIE]) res.clearCookie(name, { path: '/' });
}

export function endSession(db, req, res) {
  for (const token of tokens(req))
    db.prepare('DELETE FROM sessions WHERE token=?').run(hashToken(token));
  clearSessionCookies(res);
}
