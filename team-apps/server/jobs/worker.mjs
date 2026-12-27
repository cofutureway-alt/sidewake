/* Runs one engine operation at a time: probe the phone, then install or renew, then verify. */
import { randomUUID, createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { transaction } from '../db/database.mjs';
import { unseal } from '../lib/security.mjs';
import { isoNow, toIso } from '../lib/util.mjs';
import { say } from '../messages/index.mjs';
import { compatible, NO_DEVICE_PROFILE } from '../services/engine.mjs';
import { effectiveLatest } from '../services/catalog.mjs';
import { notify, renewalReminders } from '../services/notifications.mjs';
import { ACTIVE, activeSQL, enqueue, RENEWAL_DAYS } from './queue.mjs';
import { failureReason } from './failure-reason.mjs';
import { createProgress, medianDuration, observe, snapshot } from './progress.mjs';

const OUTCOMES = {
  install: ['job.installDone', 'notice.installed'],
  renew: ['job.renewDone', 'notice.renewed'],
  check: ['job.checkDone', 'notice.checked'],
};
const RUNNING_KEY = { install: 'job.installing', renew: 'job.renewing', check: 'job.probing' };

export class JobWorker {
  constructor({ db, key, vpn, event, accounts, engine, interval = 2000, now = Date.now }) {
    Object.assign(this, { db, key, vpn, event, accounts, engine, interval, now });
    this.progress = new Map();
    this.online = false;
    this.lastContact = null;
    this.lastSchedule = 0;
    this.lastHealth = 0;
    this.pending = null;
    this.stopped = false;
  }

  get configured() {
    return this.engine.configured;
  }

  status() {
    const online = this.online && this.now() - this.lastContact < 90000;
    const key = !this.configured ? 'service.setup' : online ? 'service.online' : 'service.offline';
    return { online, configured: this.configured, message: say(key) };
  }

  reached() {
    this.online = true;
    this.lastContact = this.now();
  }

  start() {
    this.timer = setInterval(() => void this.tick(), this.interval);
    this.timer.unref();
    void this.tick();
  }

  /* Runs a cycle now when the loop is running, so a new request starts at once. */
  wake() {
    if (this.timer) void this.tick();
  }

  async stop() {
    this.stopped = true;
    clearInterval(this.timer);
    await this.pending;
  }

  tick() {
    if (this.pending || this.stopped) return this.pending;
    this.pending = this.runTick()
      .catch((error) => console.error('[worker]', error.code || error.name || 'Error'))
      .finally(() => {
        this.pending = null;
      });
    return this.pending;
  }

  schedule(now = this.now()) {
    renewalReminders(this.db, now);
    const rows = this.db
      .prepare(
        `SELECT installations.*,devices.user_id FROM installations
         JOIN devices ON devices.id=device_id JOIN users ON users.id=devices.user_id
         WHERE auto_renew=1 AND devices.status!='revoked' AND users.disabled=0`,
      )
      .all();
    for (const row of rows) {
      const expires = Date.parse(row.expires_at);
      if (!Number.isFinite(expires) || expires - now > RENEWAL_DAYS * 86400000) continue;
      // One automatic attempt per certificate. A failed or unclear one needs a person.
      const tried = this.db
        .prepare(
          `SELECT 1 FROM jobs WHERE device_id=? AND app_id=? AND kind='renew'
            AND ((source='scheduler' AND previous_expiry=?) OR status IN (${activeSQL}))`,
        )
        .get(row.device_id, row.app_id, row.expires_at, ...ACTIVE);
      if (tried) continue;
      const id = enqueue(this.db, {
        userId: row.user_id,
        deviceId: row.device_id,
        appId: row.app_id,
        kind: 'renew',
        source: 'scheduler',
        now,
      });
      this.db.prepare('UPDATE jobs SET previous_expiry=? WHERE id=?').run(row.expires_at, id);
    }
  }

  names(job) {
    return this.db
      .prepare(
        `SELECT (SELECT name FROM devices WHERE id=?) AS device,
          (SELECT name FROM apps WHERE id=?) AS app`,
      )
      .get(job.device_id, job.app_id);
  }

  /* Changes an active job. A job cancelled in the meantime stays cancelled. */
  setJob(job, status, key, { retryMs = 0, message = say(key, this.names(job)) } = {}) {
    return this.db
      .prepare(
        `UPDATE jobs SET status=?,message=?,message_key=?,next_attempt=?,updated_at=?
          WHERE id=? AND status IN (${activeSQL})`,
      )
      .run(status, message, key, retryMs ? this.now() + retryMs : 0, isoNow(), job.id, ...ACTIVE)
      .changes;
  }

  complete(job, status, key, options = {}) {
    const names = this.names(job);
    const message = options.message ?? say(key, names);
    if (!this.setJob(job, status, key, { message })) return;
    this.db
      .prepare('UPDATE jobs SET finished_at=? WHERE id=?')
      .run(new Date(this.now()).toISOString(), job.id);
    this.progress.delete(job.id);
    this.event(job.user_id, say('event.jobFinished'), message);
    const title =
      status === 'succeeded'
        ? OUTCOMES[job.kind][1]
        : status === 'needs_review'
          ? 'notice.review'
          : job.kind === 'check'
            ? 'notice.checkFailed'
            : 'notice.failed';
    notify(this.db, job.user_id, {
      title: say(title, names),
      detail: message,
      kind: status === 'succeeded' ? 'success' : 'error',
      dedupe: `job:${job.id}:${status}`,
      deviceId: job.device_id,
      appId: job.app_id,
    });
  }

  renewDuration() {
    const rows = this.db
      .prepare(
        `SELECT started_at,finished_at FROM jobs WHERE kind='renew' AND status='succeeded'
          AND started_at IS NOT NULL ORDER BY finished_at DESC LIMIT 20`,
      )
      .all();
    return medianDuration(rows.map((r) => Date.parse(r.finished_at) - Date.parse(r.started_at)));
  }

  progressState(job) {
    let state = this.progress.get(job.id);
    if (state) return state;
    const version =
      job.version_id &&
      this.db.prepare('SELECT size FROM app_versions WHERE id=?').get(job.version_id);
    state = createProgress({
      kind: job.kind,
      size: version?.size ?? null,
      renewMs: job.kind === 'renew' ? this.renewDuration() : undefined,
      floor: job.shown_percent ?? 0,
      now: this.now(),
    });
    if (job.dispatched && job.phase === 'execute')
      state = observe(state, { execute: true }, this.now());
    this.progress.set(job.id, state);
    return state;
  }

  track(job, seen) {
    this.progress.set(job.id, observe(this.progressState(job), seen, this.now()));
  }

  /* Progress of a running job from memory; no engine or file access. The highest percentage
     shown is kept with the job, so that a restart cannot move the bar back. */
  progressFor(job) {
    const state = this.progressState(job);
    const shown = snapshot(state, this.now());
    if (shown.percent > state.floor) {
      this.progress.set(job.id, { ...state, floor: shown.percent });
      this.db.prepare('UPDATE jobs SET shown_percent=? WHERE id=?').run(shown.percent, job.id);
    }
    return shown;
  }

  async readState(device, client = this.engine.forDevice(device)) {
    const state = await client.state();
    this.reached();
    const phone = state.phone || {};
    const safe = {
      account: {
        present: !!state.account?.present,
        ready: !!state.account?.ready,
        apple_id: state.account?.apple_id || null,
      },
      login: { phase: state.login?.phase || '', code_error: !!state.login?.code_error },
      phone: {
        reachable: phone.reachable ?? null,
        checked_at: phone.checked_at ?? null,
        checking: !!phone.checking,
        ios_version: phone.ios_version ?? null,
        error: !!phone.error,
      },
      apps: (state.apps || []).map((item) => ({
        bundle: item.bundle,
        label: item.label,
        expires: item.expires,
        members: (item.members || []).map((m) => ({
          bundle: m.bundle,
          label: m.label,
          expires: m.expires,
        })),
      })),
      vault_configured: state.vault_configured,
      updated_at: isoNow(),
    };
    this.db
      .prepare('UPDATE devices SET engine_state=? WHERE id=?')
      .run(JSON.stringify(safe), device.id);
    return state;
  }

  observePhone(device, state) {
    const phone = state.phone || {};
    if (phone.reachable !== true || !phone.udid || !phone.checked_at) return false;
    if (device.udid && device.udid !== phone.udid) {
      this.db
        .prepare("UPDATE devices SET status='identity_mismatch',last_error=? WHERE id=?")
        .run(say('device.identity', { device: device.name }), device.id);
      return false;
    }
    this.db
      .prepare(
        `UPDATE devices SET udid=?,ios_version=?,checked_at=?,status='verified',last_error=NULL
          WHERE id=? AND status!='revoked'`,
      )
      .run(phone.udid, phone.ios_version || null, toIso(phone.checked_at * 1000), device.id);
    return true;
  }

  async housekeeping() {
    if (this.now() - this.lastSchedule > 60000) {
      this.schedule();
      this.lastSchedule = this.now();
    }
    this.vpn.exportDesired();
    this.vpn.reconcileRevocations?.();
    if (!this.configured) return;
    if (this.now() - this.lastHealth > 30000) {
      this.lastHealth = this.now();
      try {
        const health = await this.engine.forDevice({ engine_profile: NO_DEVICE_PROFILE }).health();
        if (!compatible(health)) throw new Error('Engine contract mismatch');
        this.reached();
      } catch {
        this.online = false;
      }
    }
    const revoked = this.db
      .prepare("SELECT * FROM devices WHERE cleanup_pending=1 AND status='revoked' LIMIT 1")
      .get();
    if (!revoked) return;
    try {
      await this.engine.forDevice(revoked).revoke();
      this.accounts.drop(revoked.id);
      this.db.prepare('UPDATE devices SET cleanup_pending=0 WHERE id=?').run(revoked.id);
    } catch {
      /* cleanup is retried, never assumed */
    }
  }

  async runTick() {
    await this.housekeeping();
    // Resume the persisted operation before dispatching anything new.
    const inflight = this.db
      .prepare(
        `SELECT * FROM jobs WHERE dispatched=1 AND status IN ('running','needs_code')
          ORDER BY created_at LIMIT 1`,
      )
      .get();
    if (inflight) {
      await this.poll(inflight);
      const after = this.db
        .prepare('SELECT dispatched,status FROM jobs WHERE id=?')
        .get(inflight.id);
      if (after.dispatched && ['running', 'needs_code'].includes(after.status)) return;
    }
    const job = this.db
      .prepare(
        `SELECT * FROM jobs WHERE status IN (${activeSQL}) AND next_attempt<=?
          ORDER BY created_at,id LIMIT 1`,
      )
      .get(...ACTIVE, this.now());
    if (job) await this.advance(job);
  }

  async advance(job) {
    if (job.deadline && this.now() > job.deadline)
      return this.complete(job, 'failed', 'job.expired');
    if (!this.configured)
      return this.setJob(job, 'waiting_configuration', 'job.waitService', { retryMs: 30000 });
    const device = this.db
      .prepare(
        `SELECT devices.*,users.disabled FROM devices JOIN users ON users.id=user_id
          WHERE devices.id=?`,
      )
      .get(job.device_id);
    if (!device || device.status === 'revoked' || device.disabled)
      return this.complete(job, 'cancelled', 'job.cancelledUnavailable');
    const secret = this.db.prepare('SELECT envelope FROM secrets WHERE device_id=?').get(device.id);
    if (!secret) return this.setJob(job, 'waiting_pairing', 'job.waitPairing', { retryMs: 30000 });
    const tunnel = this.vpn.mode !== 'wifi';
    if (tunnel && (!device.vpn_ip || !this.vpn.peerState(device.id).applied))
      return this.setJob(job, 'waiting_configuration', 'job.waitNetwork', { retryMs: 30000 });
    try {
      const client = this.engine.forDevice(device);
      await client.ensure(device.name);
      const state = await this.readState(device, client);
      if (state.busy) return this.setJob(job, 'queued', 'job.engineBusy', { retryMs: 10000 });
      if (!state.vault_configured)
        return this.setJob(job, 'waiting_configuration', 'job.waitVault', { retryMs: 30000 });
      const bytes = unseal(secret.envelope, this.key, device.id);
      const digest = createHash('sha256').update(bytes).digest('hex');
      if (!state.pairing_present || device.imported_digest !== digest) {
        // Without an address the engine searches the local network.
        await client.importPairing(bytes, tunnel ? [`${device.vpn_ip}:49152`] : []);
        this.db
          .prepare('UPDATE devices SET imported_digest=?,pairing_digest=? WHERE id=?')
          .run(digest, digest, device.id);
        job.phase = 'prepare';
      }
      if (job.kind !== 'check' && !state.account?.ready)
        return this.setJob(job, 'waiting_account', 'job.waitAccount', { retryMs: 15000 });
      if (job.phase !== 'execute' || job.kind === 'check')
        return await this.dispatch(job, 'probe', (id) => client.check(id));
      return await this.execute(job, device, client);
    } catch (error) {
      this.online = false;
      const fresh = this.db.prepare('SELECT dispatched FROM jobs WHERE id=?').get(job.id);
      // A lost acknowledgement is reconciled later using the engine's receipt.
      if (fresh.dispatched) return;
      const key = error.engineStatus === 409 ? 'job.engineBusy' : 'job.serviceLost';
      this.setJob(job, 'waiting_configuration', key, { retryMs: 15000 });
    }
  }

  /* The version an install job is for, or the reason it cannot run. */
  installTarget(job) {
    const app = this.db.prepare('SELECT * FROM apps WHERE id=?').get(job.app_id);
    if (!app || app.removed_at) return { refuse: ['cancelled', 'job.cancelledHidden'] };
    const rows = this.db
      .prepare('SELECT * FROM app_versions WHERE app_id=? ORDER BY created_at DESC, rowid DESC')
      .all(app.id);
    const version = job.version_id
      ? rows.find((row) => row.id === job.version_id)
      : effectiveLatest(app, rows);
    const owner = this.db.prepare('SELECT role FROM users WHERE id=?').get(job.user_id);
    if (version && owner.role !== 'admin' && (!app.published || !version.published))
      return { refuse: ['cancelled', 'job.cancelledHidden'] };
    if (!version?.file || !existsSync(version.file))
      return { refuse: ['failed', 'job.fileMissing'] };
    return { version };
  }

  async execute(job, device, client) {
    const installed = this.db
      .prepare('SELECT * FROM installations WHERE device_id=? AND app_id=?')
      .get(device.id, job.app_id);
    let version;
    if (job.kind === 'install') {
      const target = this.installTarget(job);
      if (target.refuse) return this.complete(job, ...target.refuse);
      version = { id: target.version.id, label: target.version.version };
    } else {
      // A renewal keeps the installed version; the engine holds its own copy of the app.
      if (!installed) return this.complete(job, 'failed', 'job.notInstalled');
      version = { id: installed.version_id, label: installed.version };
    }
    this.db
      .prepare('UPDATE jobs SET version_id=?,artifact_version=?,previous_expiry=? WHERE id=?')
      .run(version.id, version.label, installed?.expires_at ?? null, job.id);
    Object.assign(job, { version_id: version.id });
    const file =
      job.kind === 'install' &&
      this.db.prepare('SELECT file FROM app_versions WHERE id=?').get(version.id).file;
    await this.dispatch(job, 'execute', (id) =>
      job.kind === 'install'
        ? client.install(id, file, { withoutExtensions: !!job.without_extensions })
        : client.renew(id, installed.bundle),
    );
  }

  async dispatch(job, phase, send) {
    const id = randomUUID();
    const key = phase === 'probe' ? 'job.probing' : RUNNING_KEY[job.kind];
    const executing = phase === 'execute';
    const changed = this.db
      .prepare(
        `UPDATE jobs SET remote_id=?,phase=?,dispatched=1,status='running',attempts=attempts+1,
          updated_at=?,message=?,message_key=?,started_at=COALESCE(?,started_at)
          WHERE id=? AND status IN (${activeSQL})`,
      )
      .run(
        id,
        phase,
        isoNow(),
        say(key, this.names(job)),
        key,
        executing ? new Date(this.now()).toISOString() : null,
        job.id,
        ...ACTIVE,
      ).changes;
    if (!changed) return;
    Object.assign(job, { phase, dispatched: 1 });
    this.track(job, { execute: executing });
    try {
      await send(id);
    } catch (error) {
      // Only "busy" is certain. A lost response may still mean the install happened.
      if (error.engineStatus !== 409) return;
      this.db.prepare('UPDATE jobs SET dispatched=0 WHERE id=?').run(job.id);
      this.setJob(job, 'queued', 'job.engineBusy', { retryMs: 10000 });
    }
  }

  async poll(job) {
    const device = this.db.prepare('SELECT * FROM devices WHERE id=?').get(job.device_id);
    if (!device || device.status === 'revoked')
      return this.complete(job, 'needs_review', 'job.removedWhileRunning');
    const expired = job.deadline && this.now() > job.deadline;
    try {
      const state = await this.readState(device);
      const operation = state.operation;
      if (!operation || operation.id !== job.remote_id || operation.status === 'interrupted') {
        if (job.phase !== 'probe') return this.complete(job, 'needs_review', 'job.interrupted');
        return this.backToProbe(job, 15000);
      }
      if (operation.status === 'running') return this.follow(job, state, expired);
      if (operation.status !== 'completed')
        return this.complete(job, 'needs_review', 'job.interrupted');
      if (job.phase === 'probe') return this.probed(job, device, state, operation);
      if (!operation.ok)
        return this.complete(job, 'failed', null, failureReason(state, this.names(job)));
      return this.verify(job, device, state, operation);
    } catch (error) {
      this.online = false;
      if (error.engineStatus === undefined) console.error('[worker]', error.name);
      if (expired) this.complete(job, 'needs_review', 'job.interrupted');
    }
  }

  follow(job, state, expired) {
    if (expired) return this.complete(job, 'needs_review', 'job.tooLong');
    if (job.phase === 'execute') this.track(job, { execute: true, lines: state.job?.lines ?? [] });
    if (state.login?.phase === 'needs_code') return this.setJob(job, 'needs_code', 'job.needsCode');
    const key = state.job?.waiting_for_phone
      ? 'job.waitPhone'
      : job.phase === 'probe'
        ? 'job.probing'
        : RUNNING_KEY[job.kind];
    this.setJob(job, 'running', key);
  }

  backToProbe(job, retryMs) {
    this.db.prepare("UPDATE jobs SET dispatched=0,phase='prepare' WHERE id=?").run(job.id);
    this.setJob(job, 'waiting_phone', 'job.waitPhone', { retryMs });
  }

  probed(job, device, state, operation) {
    if (!operation.ok || !this.observePhone(device, state)) {
      if (device.udid && state.phone?.udid && device.udid !== state.phone.udid)
        return this.complete(job, 'needs_review', 'job.identity');
      return this.backToProbe(job, 60000);
    }
    if (job.kind === 'check') return this.complete(job, 'succeeded', 'job.checkDone');
    this.db.prepare("UPDATE jobs SET phase='execute',dispatched=0 WHERE id=?").run(job.id);
    this.setJob(job, 'running', RUNNING_KEY[job.kind]);
  }

  /* Success needs proof from the phone: the app is there and its certificate is new. */
  verify(job, device, state, operation) {
    const app = this.db.prepare('SELECT * FROM apps WHERE id=?').get(job.app_id);
    const signed = state.account?.team_id ? `${app.bundle}.${state.account.team_id}` : null;
    const found = state.apps?.find((item) => item.bundle === app.bundle || item.bundle === signed);
    const expiry = Date.parse(found?.expires);
    const proven =
      this.observePhone(device, state) &&
      Array.isArray(state.installed_bundles) &&
      state.installed_bundles.includes(found?.bundle) &&
      Number.isFinite(expiry) &&
      expiry > this.now() &&
      (state.phone.checked_at || 0) >= operation.started_at &&
      !(job.kind === 'renew' && job.previous_expiry && expiry <= Date.parse(job.previous_expiry));
    if (!proven) return this.complete(job, 'needs_review', 'job.unverified');
    const now = new Date(this.now()).toISOString();
    transaction(this.db, () => {
      this.db
        .prepare(
          `INSERT INTO installations(device_id,app_id,bundle,version,version_id,expires_at,
             verified_at,installed_at) VALUES(?,?,?,?,?,?,?,?)
           ON CONFLICT(device_id,app_id) DO UPDATE SET bundle=excluded.bundle,
             version=excluded.version,version_id=excluded.version_id,
             expires_at=excluded.expires_at,verified_at=excluded.verified_at,
             installed_at=COALESCE(excluded.installed_at,installations.installed_at)`,
        )
        .run(
          device.id,
          app.id,
          found.bundle,
          job.artifact_version ?? app.version,
          job.version_id,
          new Date(expiry).toISOString(),
          now,
          job.kind === 'install' ? now : null,
        );
      this.complete(job, 'succeeded', OUTCOMES[job.kind][0]);
    });
  }
}
