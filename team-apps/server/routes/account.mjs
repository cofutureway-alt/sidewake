import { z } from 'zod';
import { transaction } from '../db/database.mjs';
import { requireUser } from '../http/guards.mjs';
import { password } from '../http/schemas.mjs';
import * as serialize from '../http/serializers.mjs';
import { clearSessionCookies } from '../http/session.mjs';
import { HttpError } from '../lib/http-error.mjs';
import { hashToken, passwordHash, passwordMatches } from '../lib/security.mjs';
import { say } from '../messages/index.mjs';

export function mountAccount(app, { db, event, throttle }) {
  function setPassword(userId, value, title) {
    db.prepare('UPDATE users SET password=?,must_change_password=0 WHERE id=?').run(
      passwordHash(value),
      userId,
    );
    db.prepare('DELETE FROM sessions WHERE user_id=?').run(userId);
    event(userId, say(title));
  }

  app.post('/api/account/password', requireUser, throttle, (req, res) => {
    const body = z
      .object({ current_password: z.string().min(1).max(128), password })
      .parse(req.body);
    if (!passwordMatches(body.current_password, req.user.password))
      throw new HttpError(400, 'wrong_password', say('error.password'));
    transaction(db, () => setPassword(req.user.id, body.password, 'event.passwordChanged'));
    clearSessionCookies(res);
    res.json({ ok: true });
  });

  app.post('/api/account/reset', throttle, (req, res) => {
    const body = z.object({ token: z.string().regex(/^[a-f0-9]{64}$/), password }).parse(req.body);
    transaction(db, () => {
      const hashed = hashToken(body.token);
      const row = db
        .prepare(
          `SELECT access_tokens.* FROM access_tokens JOIN users ON users.id=user_id
            WHERE token=? AND used=0 AND expires>? AND purpose='password' AND users.disabled=0`,
        )
        .get(hashed, Date.now());
      if (!row) throw new HttpError(400, 'invalid_link', say('error.resetLink'));
      db.prepare('UPDATE access_tokens SET used=1 WHERE token=?').run(hashed);
      setPassword(row.user_id, body.password, 'event.passwordReset');
    });
    res.json({ ok: true });
  });

  app.put('/api/settings', requireUser, (req, res) => {
    const body = z
      .object({ email_notifications: z.boolean(), renewal_reminder: z.boolean() })
      .parse(req.body);
    const stored = JSON.stringify({
      emailNotifications: body.email_notifications,
      renewalReminder: body.renewal_reminder,
    });
    db.prepare('INSERT OR REPLACE INTO settings VALUES(?,?)').run(req.user.id, stored);
    res.json({ settings: serialize.settings(stored) });
  });
}
