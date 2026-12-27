import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import QRCode from 'qrcode';
import { z } from 'zod';
import { CONNECTOR_FILE } from '../config/legacy.mjs';
import { transaction } from '../db/database.mjs';
import { requireUser } from '../http/guards.mjs';
import { deviceName } from '../http/schemas.mjs';
import { iconUrl } from '../http/serializers.mjs';
import { ACTIVE, activeSQL, enqueue } from '../jobs/queue.mjs';
import { HttpError } from '../lib/http-error.mjs';
import { parseJson, toIso } from '../lib/util.mjs';
import { say } from '../messages/index.mjs';
import { appleAccount } from '../services/accounts.mjs';

const MAX_DEVICES = 10;
const LOGIN_PHASES = ['working', 'needs_code', 'failed'];

export function ownedDevice(db, req) {
  const row = db
    .prepare("SELECT * FROM devices WHERE id=? AND user_id=? AND status!='revoked'")
    .get(req.params.id, req.user.id);
  if (!row) throw new HttpError(404, 'device_not_found', say('error.deviceNotFound'));
  return row;
}

export function mountDevices(app, context) {
  const { db, config, event, views, worker, vpn, accounts, throttle } = context;
  const device = (req) => ownedDevice(db, req);
  const row = (id) => db.prepare('SELECT * FROM devices WHERE id=?').get(id);

  async function engine(target) {
    if (!worker.configured) throw new HttpError(503, 'engine_setup', say('error.engineSetup'));
    const client = worker.engine.forDevice(target);
    await client.ensure(target.name);
    return client;
  }

  // The Apple account must not change under a running request.
  function requireIdle(target) {
    const busy = db
      .prepare(
        "SELECT 1 FROM jobs WHERE device_id=? AND dispatched=1 AND status IN ('running','needs_code')",
      )
      .get(target.id);
    if (busy)
      throw new HttpError(409, 'device_busy', say('error.deviceBusy', { device: target.name }));
  }

  function network(target) {
    const { id, vpn_ip } = row(target.id);
    const { mode, configured } = vpn;
    const address = vpn.wifi ? null : (vpn_ip ?? null);
    return { mode, configured, ...vpn.peerState(id), address };
  }

  /* Everything signed by this device's Apple account, matched to the library. */
  function signedApps(target, state, viewer) {
    const library = db.prepare('SELECT * FROM apps WHERE removed_at IS NULL').all();
    const byBundle = new Map(library.map((item) => [item.bundle, item]));
    // Signed bundles carry a trailing ".TEAMID".
    const match = (bundle) =>
      byBundle.get(bundle) ?? byBundle.get(bundle.slice(0, bundle.lastIndexOf('.')));
    const installed = db.prepare(
      'SELECT version FROM installations WHERE device_id=? AND app_id=?',
    );
    return (state?.apps ?? []).map((item) => {
      const found = match(item.bundle);
      const visible = found && (found.published || viewer.role === 'admin');
      return {
        bundle: item.bundle,
        name: found?.name ?? item.label ?? item.bundle,
        version: found ? (installed.get(target.id, found.id)?.version ?? null) : null,
        expires_at: toIso(item.expires) ?? item.expires,
        app_id: found?.id ?? null,
        icon_url: visible ? iconUrl(found) : null,
        extensions: (item.members ?? []).map((member) => ({
          bundle: member.bundle,
          name: member.label ?? member.bundle,
          expires_at: toIso(member.expires) ?? member.expires,
        })),
      };
    });
  }

  function detail(target, viewer) {
    const current = row(target.id);
    const state = parseJson(current.engine_state, null);
    const login = state?.login ?? {};
    const phase = LOGIN_PHASES.includes(login.phase) ? login.phase : 'idle';
    const phone = state?.phone ?? {};
    return {
      device: views.device(current),
      pairing: { done: !!db.prepare('SELECT 1 FROM secrets WHERE device_id=?').get(current.id) },
      network: network(current),
      account: {
        ready: !!state?.account?.ready,
        apple_id: state?.account?.apple_id ?? null,
        phase,
        code_error: !!login.code_error,
        error: login.code_error
          ? say('account.code')
          : phase === 'failed'
            ? say('account.failed')
            : null,
      },
      phone: {
        reachable: phone.reachable ?? null,
        checking: !!phone.checking,
        checked_at: phone.checked_at
          ? toIso(phone.checked_at * 1000)
          : (current.checked_at ?? null),
        error:
          phone.error || phone.reachable === false
            ? say('device.unreachable', { device: current.name })
            : null,
        ios_version: phone.ios_version ?? current.ios_version ?? null,
      },
      apps: signedApps(current, state, viewer),
    };
  }

  app.post('/api/devices', requireUser, (req, res) => {
    const { name } = z.object({ name: deviceName }).parse(req.body);
    const id = randomUUID();
    transaction(db, () => {
      const owned = db
        .prepare("SELECT COUNT(*) AS n FROM devices WHERE user_id=? AND status!='revoked'")
        .get(req.user.id).n;
      if (owned >= MAX_DEVICES) throw new HttpError(409, 'device_limit', say('error.deviceLimit'));
      db.prepare(
        `INSERT INTO devices(id,user_id,name,status,created_at,engine_profile)
          VALUES(?,?,?,'awaiting_pairing',?,?)`,
      ).run(id, req.user.id, name, new Date().toISOString(), `device-${id}`);
      event(req.user.id, say('event.deviceAdded'), name);
    });
    res.status(201).json({ device: views.device(row(id)) });
  });

  app.patch('/api/devices/:id', requireUser, (req, res) => {
    const target = device(req);
    const { name } = z.object({ name: deviceName }).parse(req.body);
    db.prepare('UPDATE devices SET name=? WHERE id=?').run(name, target.id);
    event(req.user.id, say('event.deviceRenamed'), name);
    res.json({ device: views.device(row(target.id)) });
  });

  app.delete('/api/devices/:id', requireUser, (req, res) => {
    const target = device(req);
    transaction(db, () => {
      db.prepare('DELETE FROM secrets WHERE device_id=?').run(target.id);
      db.prepare('DELETE FROM pairing_sessions WHERE device_id=?').run(target.id);
      db.prepare("UPDATE vpn_peers SET envelope='',state='revoking' WHERE device_id=?").run(
        target.id,
      );
      db.prepare(
        "UPDATE devices SET status='revoked',cleanup_pending=?,engine_state=NULL WHERE id=?",
      ).run(Number(!!target.imported_digest || !!target.engine_state), target.id);
      const now = new Date().toISOString();
      db.prepare(
        `UPDATE jobs SET status='cancelled',message=?,message_key='job.cancelledDevice',
          updated_at=?,finished_at=?
          WHERE device_id=? AND dispatched=0 AND status IN (${activeSQL})`,
      ).run(say('job.cancelledDevice', { device: target.name }), now, now, target.id, ...ACTIVE);
      event(req.user.id, say('event.deviceRemoved'), target.name);
    });
    accounts.drop(target.id);
    vpn.exportDesired();
    res.json({ ok: true });
  });

  app.get('/api/devices/:id', requireUser, async (req, res) => {
    const target = device(req);
    if (worker.configured) {
      try {
        await worker.readState(target, await engine(target));
      } catch {
        /* the saved state is shown with its own timestamps */
      }
    }
    res.json(detail(target, req.user));
  });

  app.get('/api/devices/:id/account', requireUser, async (req, res) => {
    const target = device(req);
    const cached = !req.query.refresh && accounts.get(target.id);
    if (cached) return res.json(cached);
    const client = await engine(target);
    const data = appleAccount(await client.accountOverview());
    accounts.set(target.id, data);
    res.json(data);
  });

  app.post('/api/devices/:id/check', requireUser, (req, res) => {
    const target = device(req);
    const id = enqueue(db, { userId: req.user.id, deviceId: target.id, kind: 'check' });
    db.prepare('UPDATE jobs SET next_attempt=0 WHERE id=?').run(id);
    worker.wake();
    res.status(202).json({ job: views.jobById(id, req.user) });
  });

  app.post('/api/devices/:id/apple/login', requireUser, throttle, async (req, res) => {
    const target = device(req);
    requireIdle(target);
    const body = z
      .object({ apple_id: z.email().max(200), password: z.string().min(1).max(200) })
      .parse(req.body);
    const client = await engine(target);
    const state = await worker.readState(target, client);
    if (!state.vault_configured) throw new HttpError(503, 'vault_setup', say('error.vault'));
    if (state.busy) throw new HttpError(409, 'engine_busy', say('error.engineBusy'));
    const operation = randomUUID();
    db.prepare('INSERT OR REPLACE INTO apple_logins VALUES(?,?,?)').run(
      target.id,
      operation,
      new Date().toISOString(),
    );
    accounts.drop(target.id);
    await client.login(operation, body.apple_id, body.password);
    event(req.user.id, say('event.loginStarted'), target.name);
    res.status(202).json({ ok: true });
  });

  app.post('/api/devices/:id/apple/code', requireUser, throttle, async (req, res) => {
    const target = device(req);
    const { code } = z.object({ code: z.string().regex(/^\d{6}$/) }).parse(req.body);
    await (await engine(target)).code(code);
    accounts.drop(target.id);
    res.json({ ok: true });
  });

  app.post('/api/devices/:id/apple/resend', requireUser, throttle, async (req, res) => {
    await (await engine(device(req))).resend();
    res.json({ ok: true });
  });

  app.post('/api/devices/:id/apple/logout', requireUser, async (req, res) => {
    const target = device(req);
    requireIdle(target);
    await (await engine(target)).logout();
    accounts.drop(target.id);
    db.prepare('DELETE FROM apple_logins WHERE device_id=?').run(target.id);
    db.prepare('UPDATE devices SET engine_state=NULL WHERE id=?').run(target.id);
    event(req.user.id, say('event.loggedOut'), target.name);
    res.json({ ok: true });
  });

  app.post('/api/devices/:id/network', requireUser, (req, res) => {
    const target = device(req);
    vpn.provision(target);
    res.status(201).json({ network: network(target) });
  });

  app.get('/api/devices/:id/network/profile', requireUser, (req, res) => {
    const profile = vpn.profile(device(req));
    res
      .set('Content-Disposition', 'attachment; filename="Sidewake.conf"')
      .type('text/plain')
      .send(profile);
  });

  app.get('/api/devices/:id/network/qr', requireUser, async (req, res) => {
    const profile = vpn.profile(device(req));
    const svg = await QRCode.toString(profile, {
      type: 'svg',
      margin: 2,
      color: { dark: '#111111', light: '#ffffff' },
    });
    res.type('svg').send(svg);
  });

  app.get('/api/devices/:id/network/settings', requireUser, (req, res) =>
    res.json({ settings: vpn.settings(device(req)) }),
  );

  /* The copied exe, else the release. */
  app.get('/api/downloads/connector', requireUser, (req, res, next) => {
    const path = join(config.connectorDir, CONNECTOR_FILE);
    if (!existsSync(path)) return res.redirect(302, config.connectorUrl);
    res.type('application/octet-stream');
    res.download(path, CONNECTOR_FILE, { dotfiles: 'allow' }, (error) => {
      if (error) next(error);
    });
  });
}
