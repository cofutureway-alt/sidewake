// The two ways of reaching phones, and the pairing tool following the setup without a cookie.
import test from 'node:test';
import assert from 'node:assert/strict';
import { say, useNetworkMode } from '../../server/messages/index.mjs';
import { startFakeEngine } from '../helpers/fake-engine.mjs';
import { pairingFile, setupAdmin, startPortal } from '../helpers/portal.mjs';

async function pairingSession(portal, env) {
  const admin = await setupAdmin(portal);
  const { device } = (await admin.post('/devices', { name: "Sam's iPhone" })).body;
  const session = (await admin.post(`/devices/${device.id}/pairing-session`, {})).body;
  const tool = portal.client(env);
  const headers = { 'X-Pairing-Token': session.token };
  const follow = () => tool.get(`/pairing/${session.id}`, { headers });
  const upload = () => {
    const form = new FormData();
    form.set('pairing', new Blob([pairingFile()]), 'rp-pairing.plist');
    return tool.request('POST', `/pairing/${session.id}/upload`, { form, headers });
  };
  const check = () => tool.post(`/pairing/${session.id}/check`, undefined, { headers });
  return { admin, device, session, tool, follow, upload, check };
}

test('the pairing tool follows the setup of one device over the VPN', async (t) => {
  const engine = await startFakeEngine(t);
  const portal = await startPortal(t, { engine });
  const p = await pairingSession(portal);
  let state = (await p.follow()).body;
  assert.equal(state.device, "Sam's iPhone");
  assert.equal(state.paired, false);
  assert.deepEqual(state.check, { status: 'idle', message: '' });
  assert.deepEqual(
    [state.network.mode, state.network.tunnel, state.network.qr],
    ['vpn', null, null],
  );
  assert.equal(state.setup_path, `/devices/${p.device.id}/setup`);

  const wrong = await p.tool.get(`/pairing/${p.session.id}`, {
    headers: { 'X-Pairing-Token': 'wrong' },
  });
  assert.deepEqual([wrong.status, wrong.body.code], [401, 'pairing_token']);

  assert.deepEqual((await p.upload()).body, { ok: true });
  assert.equal((await p.upload()).status, 410, 'the upload is used up');
  state = (await p.follow()).body;
  assert.equal(state.paired, true);
  assert.equal(state.network.tunnel, 'Sidewake');
  assert.ok(state.network.qr.length > 20);
  assert.ok(state.network.qr.every((row) => row.length === state.network.qr.length));
  assert.match(
    state.network.profile,
    /^\[Interface\]\nPrivateKey = .+\nAddress = 10\.77\.0\.2\/32/,
  );
  assert.deepEqual(
    state.network.settings.map((item) => `${item.group}:${item.name}`),
    [
      'Interface:Private key',
      'Interface:Addresses',
      'Peer:Public key',
      'Peer:Endpoint',
      'Peer:Allowed IPs',
      'Peer:Persistent keepalive',
    ],
  );
  assert.deepEqual(
    (await p.admin.get(`/devices/${p.device.id}/network/settings`)).body.settings,
    state.network.settings,
  );
  assert.ok(Date.parse(state.expires_at) - Date.now() > 55 * 60000);

  portal.applyVpn();
  assert.equal((await p.check()).status, 202);
  assert.equal((await p.check()).status, 202);
  assert.equal(portal.db.prepare("SELECT count(*) AS n FROM jobs WHERE kind='check'").get().n, 1);
  portal.wake();
  await portal.tick();
  assert.equal((await p.follow()).body.check.status, 'running');
  engine.finish(`device-${p.device.id}`);
  await portal.tick();
  state = (await p.follow()).body;
  assert.equal(state.check.status, 'done');
  assert.match(state.check.message, /Sam's iPhone is connected/);

  portal.db.prepare('UPDATE pairing_sessions SET expires=?').run(Date.now() - 1);
  const over = await p.follow();
  assert.deepEqual([over.status, over.body.code], [410, 'pairing_expired']);
});

test('on Wi-Fi there is no VPN: the engine finds the phone itself', async (t) => {
  const engine = await startFakeEngine(t);
  const portal = await startPortal(t, { engine, env: { SIDEWAKE_NETWORK: 'wifi' } });
  t.after(() => useNetworkMode('vpn'));
  const p = await pairingSession(portal);
  await p.upload();
  const path = `/devices/${p.device.id}`;
  let detail = (await p.admin.get(path)).body;
  assert.deepEqual(
    [detail.network.mode, detail.network.configured, detail.network.provisioned],
    ['wifi', true, true],
  );
  assert.deepEqual([detail.network.address, detail.network.connected], [null, false]);
  assert.equal(detail.device.setup.network, false);
  for (const route of ['profile', 'qr', 'settings']) {
    const refused = await p.admin.get(`${path}/network/${route}`);
    assert.deepEqual([refused.status, refused.body.code], [409, 'no_vpn'], route);
  }
  assert.equal((await p.admin.post(`${path}/network`, {})).status, 201);
  assert.equal(portal.db.prepare('SELECT count(*) AS n FROM vpn_peers').get().n, 0);

  await p.check();
  portal.wake();
  await portal.tick();
  const imported = engine.calls.find((call) => call.path === '/api/team/pairing');
  assert.ok(imported, 'the pairing reaches the engine without a tunnel');
  engine.finish(`device-${p.device.id}`);
  await portal.tick();
  detail = (await p.admin.get(path)).body;
  assert.equal(detail.device.setup.network, true);
  assert.equal(detail.network.connected, true);
  assert.ok(detail.network.handshake_at);
  const { service } = (await p.admin.get('/state')).body;
  assert.deepEqual(service.network, { mode: 'wifi', configured: true, online: true });
  const state = (await p.follow()).body;
  assert.deepEqual(
    [state.network.mode, state.network.tunnel, state.network.profile, state.network.settings],
    ['wifi', null, null, []],
  );
  assert.doesNotMatch(say('device.unreachable'), /AmneziaWG/);
});

test('an unknown network mode is refused at startup', async (t) => {
  await assert.rejects(startPortal(t, { env: { SIDEWAKE_NETWORK: 'cable' } }), /vpn or wifi/);
});
