import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomBytes, randomUUID } from 'node:crypto';
import { initializeDatabase } from '../../server/db/database.mjs';
import { seal } from '../../server/lib/security.mjs';
import { enqueue } from '../../server/jobs/queue.mjs';
import { JobWorker } from '../../server/jobs/worker.mjs';
import { createAccountCache } from '../../server/services/accounts.mjs';

const BUNDLE = 'com.test.app';
const SIGNED = `${BUNDLE}.TEAM123456`;
const inDays = (days, from = Date.now()) => new Date(from + days * 86400000).toISOString();

function fixture(t, { configured = true } = {}) {
  const db = initializeDatabase(new DatabaseSync(':memory:'));
  const root = mkdtempSync(join(tmpdir(), 'sidewake-worker-'));
  const [user, device, app, version] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
  const key = randomBytes(32);
  const ipa = join(root, 'transport-test.ipa');
  writeFileSync(ipa, 'test transport fixture');
  const stamp = new Date().toISOString();
  db.prepare('INSERT INTO users(id,name,email,password,role) VALUES(?,?,?,?,?)').run(
    user,
    'Test user',
    'test@example.invalid',
    'hash',
    'employee',
  );
  db.prepare(
    'INSERT INTO devices(id,user_id,name,status,created_at,vpn_ip,engine_profile) VALUES(?,?,?,?,?,?,?)',
  ).run(device, user, 'Test phone', 'pairing_uploaded', stamp, '10.77.0.2', `device-${device}`);
  db.prepare(
    `INSERT INTO apps(id,name,subtitle,description,category,version,bundle,color,glyph,created_at,
      latest_version_id) VALUES(?,'Test app','','Only used in worker tests','Tools','1.2',?,'#fff','box',?,?)`,
  ).run(app, BUNDLE, stamp, version);
  db.prepare(
    'INSERT INTO app_versions(id,app_id,version,size,file,published,created_at) VALUES(?,?,?,?,?,1,?)',
  ).run(version, app, '1.2', 1000, ipa, stamp);
  db.prepare('INSERT INTO secrets VALUES(?,?)').run(
    device,
    seal(Buffer.from('pairing-test-only'), key, device),
  );

  const calls = [];
  const events = [];
  const state = {
    busy: false,
    vault_configured: true,
    pairing_present: false,
    account: { ready: true, present: true, team_id: 'TEAM123456' },
    login: { phase: '' },
    phone: {
      reachable: true,
      checked_at: Math.floor(Date.now() / 1000),
      udid: 'test-phone-id',
      ios_version: '18.0',
    },
    apps: [],
    installed_bundles: [],
    operation: null,
  };
  const operate = (kind) => async (id) => {
    calls.push(kind);
    state.operation = { id, kind, status: 'running', started_at: Math.floor(Date.now() / 1000) };
  };
  const client = {
    ensure: async () => {},
    state: async () => structuredClone(state),
    importPairing: async () => {
      state.pairing_present = true;
    },
    check: operate('check'),
    install: operate('install'),
    renew: operate('renew'),
    revoke: async () => {},
    health: async () => ({ product: 'Sidewake', contract_version: 2 }),
  };
  const vpn = { exportDesired() {}, peerState: () => ({ applied: true }) };
  const options = {
    db,
    key,
    vpn,
    event: (...args) => events.push(args),
    accounts: createAccountCache(),
    engine: { configured, forDevice: () => client },
  };
  const worker = new JobWorker(options);
  const add = (kind = 'install') =>
    enqueue(db, {
      userId: user,
      deviceId: device,
      appId: kind === 'check' ? null : app,
      kind,
      versionId: kind === 'install' ? version : null,
    });
  const read = (id) => db.prepare('SELECT * FROM jobs WHERE id=?').get(id);
  const complete = (ok = true) => {
    Object.assign(state.operation, { status: 'completed', ok });
    state.phone.checked_at = Math.floor(Date.now() / 1000);
  };
  const installedOnPhone = (expires = inDays(7)) => {
    state.apps = [{ bundle: SIGNED, expires }];
    state.installed_bundles = [SIGNED];
  };
  const installation = (expires, versionString = '1.2') =>
    db
      .prepare(
        'INSERT INTO installations(device_id,app_id,bundle,version,version_id,expires_at,verified_at) VALUES(?,?,?,?,?,?,?)',
      )
      .run(device, app, SIGNED, versionString, version, expires, stamp);
  const count = (table) => db.prepare(`SELECT count(*) AS n FROM ${table}`).get().n;
  // Probe, result of the probe, then the execution starts.
  const reachExecution = async () => {
    await worker.tick();
    complete();
    await worker.tick();
  };
  t.after(() => {
    db.close();
    rmSync(root, { recursive: true, force: true });
  });
  return {
    db,
    options,
    worker,
    state,
    calls,
    events,
    add,
    read,
    complete,
    installedOnPhone,
    installation,
    count,
    reachExecution,
    device,
    app,
    version,
  };
}

test('an install needs a probe, a receipt and a verified certificate', async (t) => {
  const f = fixture(t);
  const id = f.add();
  assert.equal(f.add(), id, 'duplicate pending installs share a job');
  await f.worker.tick();
  assert.deepEqual(f.calls, ['check']);
  assert.equal(f.read(id).phase, 'probe');
  f.complete();
  await f.worker.tick();
  assert.deepEqual(f.calls, ['check', 'install']);
  assert.equal(f.read(id).status, 'running');
  f.installedOnPhone();
  f.complete();
  await f.worker.tick();
  assert.equal(f.read(id).status, 'succeeded');
  assert.equal(f.read(id).message, 'Test app is installed on Test phone.');
  assert.equal(f.count('installations'), 1);
  assert.equal(f.count('notifications'), 1);
  assert.equal(f.events.length, 1);
  assert.equal(f.worker.progress.size, 0);
});

test('an engine acknowledgement alone never reports success', async (t) => {
  const f = fixture(t);
  const id = f.add();
  await f.reachExecution();
  f.complete();
  await f.worker.tick();
  assert.equal(f.read(id).status, 'needs_review');
  assert.equal(f.count('installations'), 0);
});

test('a restart resumes the running operation without sending the IPA twice', async (t) => {
  const f = fixture(t);
  const id = f.add();
  await f.reachExecution();
  const restarted = new JobWorker(f.options);
  await restarted.tick();
  assert.deepEqual(f.calls, ['check', 'install']);
  assert.equal(restarted.progressFor(f.read(id)).phase, 'preparing');
  f.state.operation = null;
  await restarted.tick();
  assert.equal(f.read(id).status, 'needs_review');
  await restarted.tick();
  assert.deepEqual(f.calls, ['check', 'install']);
});

test('offline and different phones never reach signing', async (t) => {
  const f = fixture(t);
  const id = f.add();
  await f.worker.tick();
  f.state.phone.reachable = false;
  f.complete(false);
  await f.worker.tick();
  assert.equal(f.read(id).status, 'waiting_phone');
  assert.match(f.read(id).message, /Test phone is not reachable/);
  assert.deepEqual(f.calls, ['check']);
  f.db.prepare('UPDATE jobs SET next_attempt=0 WHERE id=?').run(id);
  f.db.prepare('UPDATE devices SET udid=? WHERE id=?').run('expected-other-phone', f.device);
  f.state.phone.reachable = true;
  await f.worker.tick();
  f.complete();
  await f.worker.tick();
  assert.equal(f.read(id).status, 'needs_review');
  assert.ok(!f.calls.includes('install'));
});

test('a missing engine or Apple account stays an explicit waiting state', async (t) => {
  const f = fixture(t, { configured: false });
  const id = f.add();
  await f.worker.tick();
  assert.equal(f.read(id).status, 'waiting_configuration');
  assert.deepEqual(f.calls, []);
  f.options.engine.configured = true;
  f.state.account.ready = false;
  f.db.prepare('UPDATE jobs SET next_attempt=0 WHERE id=?').run(id);
  await f.worker.tick();
  assert.equal(f.read(id).status, 'waiting_account');
  assert.deepEqual(f.calls, []);
});

test('the scheduler reminds and renews once per certificate, one job per app', (t) => {
  const f = fixture(t);
  f.installation(inDays(2));
  f.worker.schedule();
  f.worker.schedule();
  assert.equal(f.db.prepare("SELECT count(*) AS n FROM jobs WHERE kind='renew'").get().n, 1);
  assert.equal(f.count('notifications'), 1);
  f.db.prepare("UPDATE jobs SET status='failed'").run();
  f.worker.schedule();
  assert.equal(f.count('jobs'), 1, 'no blind retry after a failure');
});

test('a renewal must move the expiry date and needs no IPA file', async (t) => {
  const f = fixture(t);
  const expires = inDays(5);
  f.installation(expires);
  f.db.prepare('UPDATE app_versions SET file=NULL').run();
  const id = f.add('renew');
  await f.reachExecution();
  assert.deepEqual(f.calls, ['check', 'renew']);
  f.installedOnPhone(expires);
  f.complete();
  await f.worker.tick();
  assert.equal(f.read(id).status, 'needs_review');
});

test('a profile without the app on the phone proves nothing', async (t) => {
  const f = fixture(t);
  const id = f.add();
  await f.reachExecution();
  f.installedOnPhone();
  f.state.installed_bundles = [];
  f.complete();
  await f.worker.tick();
  assert.equal(f.read(id).status, 'needs_review');
});

test('a library change during an install does not change the recorded version', async (t) => {
  const f = fixture(t);
  const id = f.add();
  await f.reachExecution();
  f.db.prepare('UPDATE apps SET version=?,latest_version_id=NULL WHERE id=?').run('9.9', f.app);
  f.installedOnPhone();
  f.complete();
  await f.worker.tick();
  assert.equal(f.read(id).status, 'succeeded');
  const row = f.db.prepare('SELECT version,version_id FROM installations').get();
  assert.deepEqual([row.version, row.version_id], ['1.2', f.version]);
});

test('a job cancelled while the worker talks to the engine is not started', async (t) => {
  const f = fixture(t);
  const id = f.add();
  const client = f.options.engine.forDevice();
  client.ensure = async () => f.db.prepare("UPDATE jobs SET status='cancelled'").run();
  await f.worker.tick();
  assert.equal(f.read(id).status, 'cancelled');
  assert.deepEqual(f.calls, []);
});

test('progress does not move back when the server restarts', async (t) => {
  const f = fixture(t);
  let clock = Date.now();
  const options = { ...f.options, now: () => clock };
  const worker = new JobWorker(options);
  const id = f.add();
  await worker.tick();
  clock += 30000;
  const shown = worker.progressFor(f.read(id)).percent;
  assert.ok(shown > 0);
  const restarted = new JobWorker(options);
  assert.equal(restarted.progressFor(f.read(id)).percent, shown);
});
