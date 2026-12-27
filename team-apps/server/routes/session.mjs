import { randomBytes, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { transaction } from '../db/database.mjs';
import { requireUser } from '../http/guards.mjs';
import { email, password, personName } from '../http/schemas.mjs';
import * as serialize from '../http/serializers.mjs';
import { createSession, endSession } from '../http/session.mjs';
import { HttpError } from '../lib/http-error.mjs';
import { hashToken, passwordHash, passwordMatches } from '../lib/security.mjs';
import { say } from '../messages/index.mjs';

export function mountSession(app, { db, config, event, throttle }) {
  const anyUser = () => db.prepare('SELECT 1 FROM users LIMIT 1').get();
  const userById = (id) => db.prepare('SELECT * FROM users WHERE id=?').get(id);
  // Compared when the email is unknown, so both answers take the same time.
  const timingHash = passwordHash(randomBytes(32).toString('hex'));

  function signIn(res, id, status = 200) {
    createSession(db, config, res, id);
    res.status(status).json({ user: serialize.user(userById(id)) });
  }

  app.get('/api/session', (req, res) =>
    res.json({
      user: serialize.user(req.user),
      setup_required: !anyUser(),
      setup_token_required: config.setupTokenRequired,
    }),
  );

  app.post('/api/setup', throttle, (req, res) => {
    const token = String(req.body?.setup_token ?? '');
    if (config.setupTokenRequired && hashToken(token) !== hashToken(config.setupToken))
      throw new HttpError(403, 'setup_token', say('error.setupToken'));
    const body = z.object({ name: personName, email, password }).parse(req.body);
    const id = randomUUID();
    const hash = passwordHash(body.password);
    transaction(db, () => {
      if (anyUser()) throw new HttpError(409, 'setup_done', say('error.setupDone'));
      db.prepare('INSERT INTO users(id,name,email,password,role) VALUES(?,?,?,?,?)').run(
        id,
        body.name,
        body.email,
        hash,
        'admin',
      );
      event(id, say('event.workspaceCreated'), say('event.welcome'));
    });
    signIn(res, id, 201);
  });

  app.post('/api/login', throttle, (req, res) => {
    const body = z.object({ email, password }).parse(req.body);
    const user = db.prepare('SELECT * FROM users WHERE email=?').get(body.email);
    const match = passwordMatches(body.password, user?.password || timingHash);
    if (!user || !match || user.disabled) throw new HttpError(401, 'bad_login', say('error.login'));
    signIn(res, user.id);
  });

  app.post('/api/logout', requireUser, (req, res) => {
    endSession(db, req, res);
    res.json({ ok: true });
  });
}
