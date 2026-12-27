import { randomUUID } from 'node:crypto';
import { parseJson } from '../lib/util.mjs';
import { say } from '../messages/index.mjs';
import { RENEWAL_DAYS } from '../jobs/queue.mjs';

export function notify(db, userId, { title, detail, kind = 'info', dedupe = null, ...about }) {
  db.prepare(
    `INSERT OR IGNORE INTO notifications(id,user_id,title,detail,kind,created_at,dedupe,device_id,
      app_id) VALUES(?,?,?,?,?,?,?,?,?)`,
  ).run(
    randomUUID(),
    userId,
    title,
    detail,
    kind,
    new Date().toISOString(),
    dedupe,
    about.deviceId ?? null,
    about.appId ?? null,
  );
}

export function renewalReminders(db, now = Date.now()) {
  const rows = db
    .prepare(
      `SELECT installations.*,devices.user_id,devices.name AS device_name,apps.name AS app_name,
         settings.data AS preferences
       FROM installations JOIN devices ON devices.id=device_id JOIN apps ON apps.id=app_id
       LEFT JOIN settings ON settings.user_id=devices.user_id WHERE devices.status!='revoked'`,
    )
    .all();
  for (const row of rows) {
    const expires = Date.parse(row.expires_at);
    if (!Number.isFinite(expires) || expires - now > RENEWAL_DAYS * 86400000) continue;
    if (parseJson(row.preferences, {}).renewalReminder === false) continue;
    const names = { app: row.app_name, device: row.device_name };
    notify(db, row.user_id, {
      title: say('notice.renewalDue', names),
      detail: say('notice.renewalDetail', names),
      kind: 'renewal',
      dedupe: `renewal:${row.device_id}:${row.app_id}:${row.expires_at}`,
      deviceId: row.device_id,
      appId: row.app_id,
    });
  }
}
