import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { requireAdmin } from '../http/guards.mjs';
import { ACTIVE, activeSQL } from '../jobs/queue.mjs';
import { HttpError } from '../lib/http-error.mjs';
import { say } from '../messages/index.mjs';
import { compatible, EngineError, NO_DEVICE_PROFILE } from '../services/engine.mjs';

function storage(dirs) {
  let files = 0;
  let bytes = 0;
  for (const dir of dirs)
    for (const name of readdirSync(dir)) {
      try {
        const info = statSync(join(dir, name));
        if (!info.isFile()) continue;
        files += 1;
        bytes += info.size;
      } catch {
        /* removed while counting */
      }
    }
  return { files, bytes };
}

export function mountOperations(app, { db, config, views, vpn, worker }) {
  app.get('/api/admin/runtime', requireAdmin, (req, res) => {
    const agent = vpn.agent();
    const devices = db
      .prepare(
        `SELECT devices.*,users.name AS owner FROM devices JOIN users ON users.id=user_id
          WHERE devices.status!='revoked' ORDER BY devices.created_at DESC`,
      )
      .all()
      .map((row) => ({ ...views.device(row, agent), owner: row.owner }));
    const since = new Date(Date.now() - 86400000).toISOString();
    const counts = db
      .prepare(
        `SELECT (SELECT COUNT(*) FROM users WHERE disabled=0) AS members,
          (SELECT COUNT(*) FROM apps WHERE removed_at IS NULL) AS apps,
          (SELECT COUNT(*) FROM jobs WHERE status IN (${activeSQL})) AS active_jobs,
          (SELECT COUNT(*) FROM jobs WHERE status='failed' AND finished_at>=?) AS failed_jobs_24h`,
      )
      .get(...ACTIVE, since);
    res.json({
      service: views.service(),
      counts: {
        ...counts,
        devices: devices.length,
        devices_online: devices.filter((item) => item.online).length,
      },
      storage: storage([config.paths.ipas, config.paths.icons]),
      jobs: views.allJobs(req.user),
      devices,
    });
  });

  app.post('/api/admin/runtime/probe', requireAdmin, async (req, res) => {
    if (!worker.configured) throw new HttpError(503, 'engine_setup', say('error.engineSetup'));
    try {
      const health = await worker.engine.forDevice({ engine_profile: NO_DEVICE_PROFILE }).health();
      if (!compatible(health)) throw new EngineError(502, 'version');
      worker.reached();
      res.json({ ok: true, message: say('runtime.probeOk') });
    } catch (error) {
      if (!(error instanceof HttpError)) throw error;
      worker.online = false;
      res.json({ ok: false, message: error.message });
    }
  });
}
