import { randomUUID } from 'node:crypto';
import { say } from '../messages/index.mjs';

// Automatic renewal runs this many days before expiry.
export const RENEWAL_DAYS = 3;
export const ACTIVE = [
  'queued',
  'running',
  'needs_code',
  'waiting_configuration',
  'waiting_pairing',
  'waiting_account',
  'waiting_phone',
];
export const activeSQL = ACTIVE.map(() => '?').join(',');
export const TERMINAL = ['succeeded', 'failed', 'needs_review', 'cancelled'];
const LIFETIME_MS = 48 * 3600000;

export const activeJob = (db, { deviceId, appId = null, kind }) =>
  db
    .prepare(
      `SELECT * FROM jobs WHERE device_id=? AND kind=? AND COALESCE(app_id,'')=?
        AND status IN (${activeSQL})`,
    )
    .get(deviceId, kind, appId ?? '', ...ACTIVE);

/* What the new job is about: the version to install, or the installed one to renew. */
function target(db, { deviceId, appId, kind, versionId }) {
  const installed =
    appId &&
    db.prepare('SELECT * FROM installations WHERE device_id=? AND app_id=?').get(deviceId, appId);
  if (kind === 'renew')
    return {
      from: installed?.version ?? null,
      versionId: installed?.version_id ?? null,
      version: installed?.version ?? null,
    };
  const row = versionId && db.prepare('SELECT version FROM app_versions WHERE id=?').get(versionId);
  return {
    from: installed?.version ?? null,
    versionId: versionId ?? null,
    version: row?.version ?? null,
  };
}

/* One job touches one app on one device. A second request returns the active one. */
export function enqueue(db, input) {
  const { userId, deviceId, appId = null, kind, source = 'manual', now = Date.now() } = input;
  const existing = activeJob(db, { deviceId, appId, kind });
  if (existing) return existing.id;
  const id = randomUUID();
  const stamp = new Date(now).toISOString();
  const about = target(db, input);
  const names = db
    .prepare(
      `SELECT (SELECT name FROM devices WHERE id=?) AS device,
        (SELECT name FROM apps WHERE id=?) AS app`,
    )
    .get(deviceId, appId);
  db.prepare(
    `INSERT INTO jobs(id,user_id,device_id,app_id,kind,status,message,message_key,created_at,
      phase,next_attempt,deadline,updated_at,source,version_id,artifact_version,from_version,
      without_extensions)
     VALUES(?,?,?,?,?,'queued',?,'job.queued',?,'prepare',0,?,?,?,?,?,?,?)`,
  ).run(
    id,
    userId,
    deviceId,
    appId,
    kind,
    say('job.queued', names),
    stamp,
    now + LIFETIME_MS,
    stamp,
    source,
    about.versionId,
    about.version,
    about.from,
    Number(!!input.withoutExtensions),
  );
  return id;
}
