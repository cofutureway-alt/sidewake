import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomBytes, randomUUID, createPrivateKey, createPublicKey } from 'node:crypto';
import { vpnConfig } from '../../server/config/config.mjs';
import { initializeDatabase } from '../../server/db/database.mjs';
import { seal, unseal } from '../../server/lib/security.mjs';
import { wireGuardKeys } from '../../server/lib/wireguard.mjs';
import { deviceLimits } from '../../server/services/accounts.mjs';
import { EngineClient } from '../../server/services/engine.mjs';
import { MailWorker } from '../../server/services/mail.mjs';
import { notify } from '../../server/services/notifications.mjs';
import { VpnService } from '../../server/services/vpn.mjs';

function database(t) {
  const db = initializeDatabase(new DatabaseSync(':memory:'));
  t.after(() => db.close());
  const user = randomUUID();
  db.prepare('INSERT INTO users(id,name,email,password,role) VALUES(?,?,?,?,?)').run(
    user,
    'Test',
    'test@example.invalid',
    'hash',
    'employee',
  );
  return { db, user };
}

test('the vault rejects tampering and secrets cannot be swapped between devices', () => {
  const key = randomBytes(32);
  const data = Buffer.from('secret only for test');
  const blob = seal(data, key, 'device-one');
  assert.deepEqual(unseal(blob, key, 'device-one'), data);
  assert.throws(() => unseal(blob, key, 'device-two'));
  assert.throws(() => unseal(blob, randomBytes(32), 'device-one'));
  const changed = JSON.parse(blob);
  changed.data = randomBytes(data.length).toString('base64');
  assert.throws(() => unseal(JSON.stringify(changed), key, 'device-one'));
});

test('WireGuard keys are X25519, addresses are stable, only public peers are exported', (t) => {
  const { db, user } = database(t);
  const root = mkdtempSync(join(tmpdir(), 'sidewake-vpn-'));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  const keys = wireGuardKeys();
  const privateKey = createPrivateKey({
    format: 'der',
    type: 'pkcs8',
    key: Buffer.concat([
      Buffer.from('302e020100300506032b656e04220420', 'hex'),
      Buffer.from(keys.privateKey, 'base64'),
    ]),
  });
  const derived = createPublicKey(privateKey).export({ type: 'spki', format: 'der' }).subarray(-32);
  assert.equal(derived.toString('base64'), keys.publicKey);

  const service = new VpnService({
    db,
    root,
    key: randomBytes(32),
    config: vpnConfig({
      ETSAWAA_WG_PUBLIC_KEY: keys.publicKey,
      SIDEWAKE_WG_ENDPOINT: 'vpn.example.invalid:51820',
      ETSAWAA_AWG_JC: '4',
    }),
  });
  const row = (id) => db.prepare('SELECT * FROM devices WHERE id=?').get(id);
  const devices = [randomUUID(), randomUUID()];
  for (const id of devices) {
    db.prepare('INSERT INTO devices(id,user_id,name,status,created_at) VALUES(?,?,?,?,?)').run(
      id,
      user,
      'Test',
      'awaiting_pairing',
      new Date().toISOString(),
    );
    service.provision(row(id));
  }
  assert.deepEqual(
    devices.map((id) => row(id).vpn_ip),
    ['10.77.0.2', '10.77.0.3'],
  );
  service.provision(row(devices[0]));
  assert.equal(db.prepare('SELECT count(*) AS n FROM vpn_peers').get().n, 2);
  const desired = () => JSON.parse(readFileSync(join(root, 'vpn/desired.json'), 'utf8'));
  assert.equal(desired().peers.length, 2);
  assert.ok(!JSON.stringify(desired()).includes('private'));
  const profile = service.profile(row(devices[0]));
  assert.match(profile, /Jc = 4/);
  const secret = /PrivateKey = (.+)/.exec(profile)[1];
  const stored = db.prepare('SELECT envelope FROM vpn_peers WHERE device_id=?').get(devices[0]);
  assert.ok(!stored.envelope.includes(secret));

  db.prepare('UPDATE users SET disabled=1 WHERE id=?').run(user);
  service.exportDesired();
  assert.equal(desired().peers.length, 0);
  const retired = db.prepare('SELECT public_key FROM vpn_peers WHERE device_id=?').get(devices[0]);
  db.prepare("UPDATE devices SET status='revoked' WHERE id=?").run(devices[0]);
  const applied = (peers) =>
    writeFileSync(
      join(root, 'vpn/applied.json'),
      JSON.stringify({ checked_at: new Date().toISOString(), peers, error: null }),
    );
  applied([{ public_key: retired.public_key }]);
  service.reconcileRevocations();
  assert.equal(row(devices[0]).vpn_ip, '10.77.0.2');
  applied([]);
  service.reconcileRevocations();
  assert.equal(row(devices[0]).vpn_ip, null);
});

test('mail delivery records the real result and respects preferences', async (t) => {
  const { db, user } = database(t);
  const sent = [];
  const worker = new MailWorker({
    db,
    smtp: { host: 'test.invalid', from: 'team@example.invalid' },
    transport: { sendMail: async (value) => sent.push(value), close() {} },
  });
  notify(db, user, { title: 'Test', detail: 'Only a test notification' });
  await worker.tick();
  assert.equal(sent[0].subject, 'Sidewake | Test');
  assert.equal(db.prepare('SELECT email_state FROM notifications').get().email_state, 'sent');
  db.prepare('INSERT INTO settings VALUES(?,?)').run(
    user,
    JSON.stringify({ emailNotifications: false }),
  );
  notify(db, user, { title: 'Skipped', detail: 'Preference off' });
  await worker.tick();
  assert.equal(sent.length, 1);
});

test('the engine client checks origin, identity and product, and sends both header names', async () => {
  const profileId = `device-${randomUUID()}`;
  const options = { pin: 'test', profileId };
  assert.throws(() => new EngineClient({ ...options, url: 'https://external.invalid' }));
  assert.throws(() => new EngineClient({ ...options, url: 'http://127.0.0.1:8787/internal' }));
  const answering = (payload) =>
    new EngineClient({
      ...options,
      url: 'http://127.0.0.1:8787',
      fetcher: async () => Response.json(payload),
    });
  const good = { contract_version: 2, device_profile_id: profileId };
  for (const product of ['Sidewake', 'Etsawaa Team Apps'])
    assert.ok(await answering({ ...good, product }).state());
  await assert.rejects(answering({ ...good, product: 'Other' }).state(), {
    code: 'engine_version',
  });
  await assert.rejects(
    answering({ ...good, product: 'Sidewake', device_profile_id: 'another' }).state(),
    { code: 'engine_version' },
  );
});

test('device limits map free and developer accounts', () => {
  assert.deepEqual(deviceLimits('free', 10), { installed_apps: 3, app_ids: 10, certificates: 2 });
  assert.deepEqual(deviceLimits('free', null), {
    installed_apps: 3,
    app_ids: null,
    certificates: 2,
  });
  for (const max of [null, 25])
    assert.deepEqual(deviceLimits('developer', max), {
      installed_apps: null,
      app_ids: null,
      certificates: null,
    });
});
