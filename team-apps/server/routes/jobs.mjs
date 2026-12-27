import { z } from 'zod';
import { transaction } from '../db/database.mjs';
import { requireUser } from '../http/guards.mjs';
import { ACTIVE, activeJob, enqueue } from '../jobs/queue.mjs';
import { HttpError } from '../lib/http-error.mjs';
import { say } from '../messages/index.mjs';
import { effectiveLatest } from '../services/catalog.mjs';

const request = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('install'),
    device_id: z.uuid(),
    app_id: z.string().min(1).max(100),
    version_id: z.uuid().optional(),
    without_extensions: z.boolean().optional(),
  }),
  z.object({ kind: z.literal('renew'), device_id: z.uuid(), app_id: z.string().min(1).max(100) }),
]);

export function mountJobs(app, { db, event, views, worker }) {
  function ownedDevice(req, deviceId) {
    const row = db
      .prepare("SELECT * FROM devices WHERE id=? AND user_id=? AND status!='revoked'")
      .get(deviceId, req.user.id);
    if (!row) throw new HttpError(404, 'device_not_found', say('error.deviceNotFound'));
    return row;
  }

  function ownedJob(req) {
    const row = db
      .prepare('SELECT * FROM jobs WHERE id=? AND user_id=?')
      .get(req.params.id, req.user.id);
    if (!row) throw new HttpError(404, 'job_not_found', say('error.jobNotFound'));
    return row;
  }

  /* The version an install would use. Members only get published ones. */
  function chooseVersion(user, appId, versionId) {
    const admin = user.role === 'admin';
    const row = db.prepare('SELECT * FROM apps WHERE id=? AND removed_at IS NULL').get(appId);
    if (!row || (!row.published && !admin))
      throw new HttpError(404, 'app_not_available', say('error.appNotAvailable'));
    const rows = db
      .prepare('SELECT * FROM app_versions WHERE app_id=? ORDER BY created_at DESC, rowid DESC')
      .all(appId);
    const version = versionId
      ? rows.find((item) => item.id === versionId && (item.published || admin))
      : effectiveLatest(row, rows);
    if (!version)
      throw new HttpError(404, 'version_not_available', say('error.versionNotAvailable'));
    return version;
  }

  function requireInstallation(device, appId) {
    const installed = db
      .prepare('SELECT 1 FROM installations WHERE device_id=? AND app_id=?')
      .get(device.id, appId);
    if (installed) return;
    const name = db.prepare('SELECT name FROM apps WHERE id=?').get(appId)?.name;
    throw new HttpError(
      409,
      'not_installed',
      say('error.notInstalled', { app: name, device: device.name }),
    );
  }

  function queue(userId, input) {
    const id = enqueue(db, { userId, ...input });
    db.prepare('UPDATE jobs SET next_attempt=0 WHERE id=?').run(id);
    return id;
  }

  /* The active job for the same thing, or a refusal when that one installs another version. */
  function joinable(device, appId, kind, versionId) {
    const existing = activeJob(db, { deviceId: device.id, appId, kind });
    if (existing && versionId && versionId !== existing.version_id) {
      const name = db.prepare('SELECT name FROM apps WHERE id=?').get(appId)?.name;
      throw new HttpError(
        409,
        'another_version',
        say('error.otherVersion', { app: name, device: device.name }),
      );
    }
    return existing;
  }

  app.post('/api/jobs', requireUser, (req, res) => {
    const body = request.parse(req.body);
    const id = transaction(db, () => {
      const device = ownedDevice(req, body.device_id);
      const existing = joinable(device, body.app_id, body.kind, body.version_id);
      if (existing) return existing.id;
      let versionId;
      if (body.kind === 'install')
        versionId = chooseVersion(req.user, body.app_id, body.version_id).id;
      else requireInstallation(device, body.app_id);
      event(req.user.id, say('event.jobRequested'), device.name);
      return queue(req.user.id, {
        deviceId: device.id,
        appId: body.app_id,
        kind: body.kind,
        versionId,
        withoutExtensions: body.without_extensions,
      });
    });
    worker.wake();
    res.status(202).json({ job: views.jobById(id, req.user) });
  });

  app.post('/api/jobs/:id/cancel', requireUser, (req, res) => {
    const row = ownedJob(req);
    if (!ACTIVE.includes(row.status))
      throw new HttpError(409, 'job_finished', say('error.jobFinished'));
    if (row.dispatched && row.phase === 'execute') {
      const names = views.jobById(row.id, req.user);
      throw new HttpError(
        409,
        'job_executing',
        say('error.jobRunning', { app: names.app?.name, device: names.device.name }),
      );
    }
    const device = db.prepare('SELECT name FROM devices WHERE id=?').get(row.device_id)?.name;
    const now = new Date().toISOString();
    db.prepare(
      `UPDATE jobs SET status='cancelled',message=?,message_key='job.cancelledByUser',
        updated_at=?,finished_at=? WHERE id=?`,
    ).run(say('job.cancelledByUser', { device }), now, now, row.id);
    worker.progress.delete(row.id);
    res.json({ job: views.jobById(row.id, req.user) });
  });

  app.post('/api/jobs/:id/retry', requireUser, (req, res) => {
    const row = ownedJob(req);
    if (ACTIVE.includes(row.status)) throw new HttpError(409, 'job_active', say('error.jobActive'));
    if (row.status === 'succeeded')
      throw new HttpError(409, 'cannot_retry', say('error.cannotRetry'));
    const device = ownedDevice(req, row.device_id);
    if (row.status === 'needs_review' && req.body?.reviewed !== true)
      throw new HttpError(409, 'review_first', say('error.review', { device: device.name }));
    if (row.kind === 'install') chooseVersion(req.user, row.app_id, row.version_id);
    if (row.kind === 'renew') requireInstallation(device, row.app_id);
    const id = transaction(db, () => {
      if (row.kind === 'install') joinable(device, row.app_id, row.kind, row.version_id);
      event(req.user.id, say('event.jobRetried'), device.name);
      return queue(req.user.id, {
        deviceId: device.id,
        appId: row.app_id,
        kind: row.kind,
        versionId: row.version_id,
        withoutExtensions: !!row.without_extensions,
      });
    });
    worker.wake();
    res.status(202).json({ job: views.jobById(id, req.user) });
  });

  app.patch('/api/installations/:device_id/:app_id', requireUser, (req, res) => {
    const { auto_renew } = z.object({ auto_renew: z.boolean() }).parse(req.body);
    const { device_id, app_id } = req.params;
    ownedDevice(req, device_id);
    const result = db
      .prepare('UPDATE installations SET auto_renew=? WHERE device_id=? AND app_id=?')
      .run(Number(auto_renew), device_id, app_id);
    if (!result.changes)
      throw new HttpError(404, 'installation_not_found', say('error.installationNotFound'));
    const row = db
      .prepare('SELECT * FROM installations WHERE device_id=? AND app_id=?')
      .get(device_id, app_id);
    res.json({ installation: views.installation(row) });
  });
}
