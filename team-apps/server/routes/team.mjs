import { randomBytes, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { transaction } from '../db/database.mjs';
import { requireAdmin } from '../http/guards.mjs';
import { email, password, personName } from '../http/schemas.mjs';
import * as serialize from '../http/serializers.mjs';
import { ACTIVE, activeSQL } from '../jobs/queue.mjs';
import { HttpError } from '../lib/http-error.mjs';
import { hashToken, passwordHash } from '../lib/security.mjs';
import { say } from '../messages/index.mjs';

export function mountTeam(app, { db, event }) {
  const members = (where = '', ...values) =>
    db
      .prepare(
        `SELECT users.*,(SELECT COUNT(*) FROM devices WHERE devices.user_id=users.id
           AND status!='revoked') AS devices FROM users ${where} ORDER BY name`,
      )
      .all(...values)
      .map((row) => ({ ...serialize.user(row), devices: row.devices }));

  function requireMember(id) {
    const row = db.prepare('SELECT * FROM users WHERE id=?').get(id);
    if (!row) throw new HttpError(404, 'member_not_found', say('error.memberNotFound'));
    return row;
  }

  app.get('/api/team', requireAdmin, (req, res) => res.json({ members: members() }));

  app.post('/api/team', requireAdmin, (req, res) => {
    const body = z.object({ name: personName, email, password }).parse(req.body);
    const id = randomUUID();
    const hash = passwordHash(body.password);
    transaction(db, () => {
      if (db.prepare('SELECT 1 FROM users WHERE email=?').get(body.email))
        throw new HttpError(409, 'email_taken', say('error.emailTaken'));
      // The database has always called a member an employee.
      db.prepare('INSERT INTO users(id,name,email,password,role) VALUES(?,?,?,?,?)').run(
        id,
        body.name,
        body.email,
        hash,
        'employee',
      );
      event(req.user.id, say('event.memberAdded'), body.name);
    });
    res.status(201).json({ member: members('WHERE users.id=?', id)[0] });
  });

  app.patch('/api/team/:id/access', requireAdmin, (req, res) => {
    const { disabled } = z.object({ disabled: z.boolean() }).parse(req.body);
    const user = requireMember(req.params.id);
    if (user.role === 'admin')
      throw new HttpError(409, 'admin_protected', say('error.adminProtected'));
    transaction(db, () => {
      db.prepare('UPDATE users SET disabled=? WHERE id=?').run(Number(disabled), user.id);
      if (disabled) {
        db.prepare('DELETE FROM sessions WHERE user_id=?').run(user.id);
        const now = new Date().toISOString();
        db.prepare(
          `UPDATE jobs SET status='cancelled',message=?,message_key='job.cancelledMember',
            updated_at=?,finished_at=?
            WHERE user_id=? AND dispatched=0 AND status IN (${activeSQL})`,
        ).run(say('job.cancelledMember'), now, now, user.id, ...ACTIVE);
      }
      event(req.user.id, say(disabled ? 'event.memberDisabled' : 'event.memberEnabled'), user.name);
    });
    res.json({ member: members('WHERE users.id=?', user.id)[0] });
  });

  app.post('/api/team/:id/reset-link', requireAdmin, (req, res) => {
    const user = requireMember(req.params.id);
    const token = randomBytes(32).toString('hex');
    const expires = Date.now() + 3600000;
    transaction(db, () => {
      db.prepare('DELETE FROM access_tokens WHERE user_id=?').run(user.id);
      db.prepare('INSERT INTO access_tokens(token,user_id,purpose,expires) VALUES(?,?,?,?)').run(
        hashToken(token),
        user.id,
        'password',
        expires,
      );
      event(req.user.id, say('event.resetLink'), user.name);
    });
    res.json({ path: `/reset-password#${token}`, expires_at: new Date(expires).toISOString() });
  });
}
