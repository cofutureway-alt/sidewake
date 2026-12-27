/* Reads rows and shapes them into the API types that need more than one table. */
import * as serialize from '../http/serializers.mjs';
import { ACTIVE, activeSQL, TERMINAL } from '../jobs/queue.mjs';
import { compareVersions, parseJson, toIso } from '../lib/util.mjs';
import { say } from '../messages/index.mjs';
import { effectiveLatest } from './catalog.mjs';

const ONLINE_MS = 180000;
const RETRYABLE = ['failed', 'cancelled', 'needs_review'];
const WAITING_FOR = {
  queued: 'queue',
  needs_code: 'code',
  waiting_pairing: 'pairing',
  waiting_account: 'account',
  waiting_phone: 'phone',
};

const JOB_SQL = `SELECT jobs.*,devices.name AS device_name,devices.status AS device_status,
    apps.name AS app_name,apps.icon_file AS app_icon,apps.updated_at AS app_updated_at,
    apps.created_at AS app_created_at,apps.removed_at AS app_removed_at,
    apps.published AS app_published,users.name AS owner
  FROM jobs LEFT JOIN devices ON devices.id=jobs.device_id
  LEFT JOIN users ON users.id=jobs.user_id LEFT JOIN apps ON apps.id=jobs.app_id`;

function waitingFor(row) {
  if (row.status === 'waiting_configuration')
    return row.message_key === 'job.waitNetwork' ? 'network' : 'service';
  if (row.status === 'running') return row.message_key === 'job.waitPhone' ? 'phone' : null;
  return WAITING_FOR[row.status] ?? null;
}

export function createViews({ db, vpn, worker, mail, now = Date.now }) {
  const statements = new Map();
  const prepare = (sql) => {
    if (!statements.has(sql)) statements.set(sql, db.prepare(sql));
    return statements.get(sql);
  };

  function job(row, viewer) {
    const done = TERMINAL.includes(row.status);
    const waiting_for = done ? null : waitingFor(row);
    const running = !done && !waiting_for;
    const { phase, ...progress } = running ? worker.progressFor(row) : {};
    const showIcon = !row.app_removed_at && (row.app_published || viewer?.role === 'admin');
    return {
      id: row.id,
      kind: row.kind,
      status: done ? row.status : running ? 'running' : 'waiting',
      phase: done ? 'done' : running ? phase : 'waiting',
      waiting_for,
      device: { id: row.device_id, name: row.device_name ?? '' },
      app: row.app_id
        ? {
            id: row.app_id,
            name: row.app_name ?? '',
            icon_url: showIcon
              ? serialize.iconUrl({
                  id: row.app_id,
                  icon_file: row.app_icon,
                  updated_at: row.app_updated_at,
                  created_at: row.app_created_at,
                })
              : null,
          }
        : null,
      version:
        row.kind !== 'check' && row.artifact_version
          ? { id: row.version_id ?? null, version: row.artifact_version }
          : null,
      from_version: row.from_version ?? null,
      message: row.message,
      progress: running ? progress : null,
      without_extensions: !!row.without_extensions,
      created_at: row.created_at,
      updated_at: row.updated_at ?? row.created_at,
      finished_at: row.finished_at ?? null,
      can_cancel: !done && !(row.dispatched && row.phase === 'execute'),
      can_retry:
        RETRYABLE.includes(row.status) &&
        !!row.device_status &&
        row.device_status !== 'revoked' &&
        !(row.kind === 'install' && row.app_removed_at),
    };
  }

  const jobRow = (id) => prepare(`${JOB_SQL} WHERE jobs.id=?`).get(id);
  const jobById = (id, viewer) => job(jobRow(id), viewer);

  /* Every active job, then the last 40 finished ones, newest first. */
  function stateJobs(viewer) {
    const active = prepare(`${JOB_SQL} WHERE jobs.user_id=? AND jobs.status IN (${activeSQL})`).all(
      viewer.id,
      ...ACTIVE,
    );
    const finished = prepare(
      `${JOB_SQL} WHERE jobs.user_id=? AND jobs.status NOT IN (${activeSQL})
        ORDER BY jobs.created_at DESC LIMIT 40`,
    ).all(viewer.id, ...ACTIVE);
    return [...active, ...finished]
      .sort((a, b) => b.created_at.localeCompare(a.created_at))
      .map((row) => job(row, viewer));
  }

  function progressJobs(viewer) {
    const since = new Date(now() - 60000).toISOString();
    return prepare(
      `${JOB_SQL} WHERE jobs.user_id=? AND (jobs.status IN (${activeSQL}) OR jobs.finished_at>=?)
        ORDER BY jobs.created_at DESC`,
    )
      .all(viewer.id, ...ACTIVE, since)
      .map((row) => job(row, viewer));
  }

  function allJobs(viewer, limit = 200) {
    return prepare(`${JOB_SQL} ORDER BY jobs.created_at DESC LIMIT ?`)
      .all(limit)
      .map((row) => ({ ...job(row, viewer), owner: row.owner ?? '' }));
  }

  function device(row, agent = vpn.agent()) {
    const state = parseJson(row.engine_state, null);
    const peer = vpn.peerState(row.id, agent);
    const checked = row.checked_at ?? null;
    const seen = [checked, peer.handshake_at].filter(Boolean).sort().at(-1) ?? null;
    const setup = {
      pairing: !!prepare('SELECT 1 FROM secrets WHERE device_id=?').get(row.id),
      network: peer.provisioned && (peer.applied || !!peer.handshake_at),
      account: !!state?.account?.ready,
      check: !!checked,
    };
    return {
      id: row.id,
      name: row.name,
      created_at: row.created_at,
      ios_version: row.ios_version ?? null,
      online: peer.connected || (!!checked && now() - Date.parse(checked) < ONLINE_MS),
      last_seen_at: seen,
      checked_at: checked,
      last_error:
        row.last_error ??
        (state?.phone?.reachable === false
          ? say('device.unreachable', { device: row.name })
          : null),
      setup,
      ready: Object.values(setup).every(Boolean),
    };
  }

  function devices(userId) {
    const agent = vpn.agent();
    return prepare(
      "SELECT * FROM devices WHERE user_id=? AND status!='revoked' ORDER BY created_at DESC",
    )
      .all(userId)
      .map((row) => device(row, agent));
  }

  function updateAvailable(row) {
    const app = prepare('SELECT * FROM apps WHERE id=?').get(row.app_id);
    if (!app || app.removed_at || !app.published) return false;
    const rows = prepare(
      'SELECT * FROM app_versions WHERE app_id=? ORDER BY created_at DESC, rowid DESC',
    ).all(app.id);
    const latest = effectiveLatest(app, rows);
    if (!latest || latest.id === row.version_id) return false;
    const current = rows.find((item) => item.id === row.version_id);
    return current
      ? latest.created_at > current.created_at
      : compareVersions(latest.version, row.version) > 0;
  }

  const installation = (row) => ({
    device_id: row.device_id,
    app_id: row.app_id,
    version_id: row.version_id ?? null,
    version: row.version,
    installed_at: row.installed_at ?? null,
    verified_at: toIso(row.verified_at) ?? row.verified_at,
    expires_at: row.expires_at,
    auto_renew: !!row.auto_renew,
    update_available: updateAvailable(row),
  });

  const installations = (userId) =>
    prepare(
      `SELECT installations.* FROM installations JOIN devices ON devices.id=device_id
        WHERE devices.user_id=? AND devices.status!='revoked'`,
    )
      .all(userId)
      .map(installation);

  function service() {
    const network = vpn.status();
    return {
      signing: worker.status(),
      network,
      mail: { configured: mail.configured },
    };
  }

  return {
    job,
    jobById,
    stateJobs,
    progressJobs,
    allJobs,
    device,
    devices,
    installation,
    installations,
    service,
  };
}
