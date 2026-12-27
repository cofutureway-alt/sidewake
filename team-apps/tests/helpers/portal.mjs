// The real application on a random port with a temporary data folder. The worker does not run
// on its own: a test calls `tick()`.
import assert from 'node:assert/strict';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { createApp } from '../../server/app.mjs';
import { loadConfig } from '../../server/config/config.mjs';
import { openDatabase } from '../../server/db/database.mjs';
import { wireGuardKeys } from '../../server/lib/wireguard.mjs';
import { createServices } from '../../server/services/index.mjs';
import { createClient } from './client.mjs';
import { buildIpa, makePng, xmlPlist } from './sample-ipa.mjs';

export const PASSWORD = 'temporary-test-password';

export async function startPortal(t, { engine, env = {} } = {}) {
  // Made by loadConfig, so a refused setting leaves nothing behind.
  const dir = join(tmpdir(), `sidewake-test-${randomUUID()}`);
  const config = loadConfig(
    {
      PORT: '0',
      SIDEWAKE_DATA_DIR: dir,
      SIDEWAKE_WG_PUBLIC_KEY: wireGuardKeys().publicKey,
      SIDEWAKE_WG_ENDPOINT: 'vpn.example.invalid:51820',
      ...(engine ? { ALTKEEPER_URL: engine.url, ALTKEEPER_PIN: 'test-pin' } : {}),
      ...env,
    },
    { cwd: dir },
  );
  const db = openDatabase(config.paths.root);
  const services = createServices({ config, db });
  await services.imports.start();
  const app = createApp({ config, db, services });
  const server = app.listen(0, '127.0.0.1');
  await new Promise((done) => server.once('listening', done));
  const url = `http://127.0.0.1:${server.address().port}`;
  t.after(async () => {
    server.closeAllConnections();
    server.close();
    await services.worker.stop();
    await services.imports.stop();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const portal = {
    dir,
    url,
    db,
    config,
    services,
    client: (options) => createClient(url, options),
    tick: () => services.worker.tick(),
    /* What the VPN agent writes once every wanted peer is on the interface. */
    applyVpn() {
      services.vpn.exportDesired();
      const desired = JSON.parse(readFileSync(join(dir, 'vpn', 'desired.json'), 'utf8'));
      writeFileSync(
        join(dir, 'vpn', 'applied.json'),
        JSON.stringify({
          checked_at: new Date().toISOString(),
          peers: desired.peers,
          stats: {},
          error: null,
        }),
      );
    },
    wake: () => db.exec('UPDATE jobs SET next_attempt=0'),
  };
  return portal;
}

export async function setupAdmin(portal) {
  const admin = portal.client();
  const response = await admin.post('/setup', {
    name: 'Test admin',
    email: 'admin@example.invalid',
    password: PASSWORD,
  });
  assert.equal(response.status, 201, JSON.stringify(response.body));
  return admin;
}

export async function addMember(portal, admin, name = 'Sam') {
  const email = `${name.toLowerCase()}@example.invalid`;
  const created = await admin.post('/team', { name, email, password: PASSWORD });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const member = portal.client();
  assert.equal((await member.post('/login', { email, password: PASSWORD })).status, 200);
  member.id = created.body.member.id;
  return member;
}

export function pairingFile() {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const raw = (key, type) => key.export({ type, format: 'der' }).subarray(-32);
  const data = (buffer) => `<data>${buffer.toString('base64')}</data>`;
  const body = xmlPlist({ identifier: randomUUID() })
    .toString()
    .replace(
      '<dict>',
      `<dict><key>private_key</key>${data(raw(privateKey, 'pkcs8'))}<key>public_key</key>${data(raw(publicKey, 'spki'))}`,
    );
  return Buffer.from(body);
}

export async function uploadPairing(client, deviceId) {
  const session = (await client.post(`/devices/${deviceId}/pairing-session`, {})).body;
  const form = new FormData();
  form.set('pairing', new Blob([pairingFile()]), 'pairing.plist');
  const response = await client.request('POST', `/pairing/${session.id}/upload`, {
    form,
    headers: { 'X-Pairing-Token': session.token },
  });
  return { response, session };
}

/* A device that is paired, on the network and ready for requests. */
export async function addDevice(portal, client, name = "Sam's iPhone") {
  const created = await client.post('/devices', { name });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const { id } = created.body.device;
  assert.equal((await uploadPairing(client, id)).response.status, 200);
  assert.equal((await client.post(`/devices/${id}/network`, {})).status, 201);
  portal.applyVpn();
  return { id, profile: `device-${id}` };
}

/* Brings an IPA in through the same upload routes the web app uses, and publishes it. */
export async function publishIpa(admin, ipa = {}, body = {}) {
  const bytes = buildIpa({ icon: makePng(120), ...ipa });
  const created = await admin.post('/admin/imports', { file_name: 'app.ipa', size: bytes.length });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const { id } = created.body.import;
  await admin.put(`/admin/imports/${id}/chunks?offset=0`, undefined, { raw: bytes });
  for (let attempt = 0; attempt < 500; attempt += 1) {
    const { body: current } = await admin.get(`/admin/imports/${id}`);
    if (current.import.phase === 'ready') break;
    assert.notEqual(current.import.phase, 'failed', current.import.error);
    await new Promise((done) => setTimeout(done, 5));
  }
  const published = await admin.post(`/admin/imports/${id}/publish`, body);
  assert.equal(published.status, 201, JSON.stringify(published.body));
  return published.body;
}

/* Runs one job through probe, execution and verification. */
export async function runJob(portal, engine, device, { bundle, days, ok = true } = {}) {
  portal.wake();
  await portal.tick();
  engine.finish(device.profile, { ok: true });
  await portal.tick();
  engine.finish(device.profile, { ok, bundle, days });
  await portal.tick();
}
