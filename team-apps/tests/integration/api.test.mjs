import test from 'node:test';
import assert from 'node:assert/strict';
import {
  addDevice,
  addMember,
  PASSWORD,
  setupAdmin,
  startPortal,
  uploadPairing,
} from '../helpers/portal.mjs';

const credentials = { email: 'admin@example.invalid', password: PASSWORD };

test('setup, sessions, request checks and errors', async (t) => {
  const portal = await startPortal(t);
  const visitor = portal.client();
  assert.deepEqual((await visitor.get('/session')).body, {
    user: null,
    setup_required: true,
    setup_token_required: false,
  });
  assert.deepEqual((await visitor.get('/health')).body, { ok: true });
  assert.equal((await visitor.get('/state')).status, 401);
  const unknown = await visitor.get('/nothing');
  assert.deepEqual([unknown.status, unknown.body.code], [404, 'not_found']);

  const admin = await setupAdmin(portal);
  assert.match(admin.cookie, /^sidewake=/);
  assert.equal((await admin.get('/session')).body.user.role, 'admin');
  assert.equal((await visitor.post('/setup', { name: 'Again', ...credentials })).status, 409);

  const forged = portal.client({ header: null });
  assert.equal((await forged.post('/login', credentials)).status, 403);
  const origin = (value) => admin.post('/notifications/read', {}, { headers: { Origin: value } });
  assert.equal((await origin('https://evil.example')).status, 403);
  assert.equal((await origin('http://localhost:5173')).status, 200);
  assert.equal((await origin(portal.url)).status, 200);
  const earlier = portal.client({ header: 'X-Etsawaa-Client' });
  assert.equal((await earlier.post('/login', credentials)).status, 200);
  const token = earlier.cookie.split('=')[1];
  const old = portal.client();
  old.cookie = `etsawaa=${token}`;
  assert.equal((await old.get('/session')).body.user.email, credentials.email);
  assert.equal((await old.post('/logout', {})).status, 200);
  assert.equal((await earlier.get('/state')).status, 401);

  const malformed = await admin.request('POST', '/devices', {
    raw: undefined,
    form: '{',
    headers: { 'Content-Type': 'application/json' },
  });
  assert.equal(malformed.body.code, 'bad_json');
  assert.equal((await admin.post('/devices', {})).body.code, 'invalid_input');
  assert.equal(
    (await visitor.post('/login', { ...credentials, password: 'x'.repeat(11) })).status,
    400,
  );
  const state = (await admin.get('/state')).body;
  assert.deepEqual(state.settings, { email_notifications: true, renewal_reminder: true });
  assert.equal(state.service.signing.configured, false);
  assert.equal(state.service.mail.configured, false);
  const saved = await admin.put('/settings', {
    email_notifications: false,
    renewal_reminder: true,
  });
  assert.equal(saved.body.settings.email_notifications, false);
});

test('login attempts are limited', async (t) => {
  const portal = await startPortal(t);
  const visitor = portal.client();
  let last;
  for (let i = 0; i < 21; i += 1)
    last = await visitor.post('/login', { email: 'x@example.invalid', password: PASSWORD });
  assert.equal(last.status, 429);
});

test('devices belong to their owner; pairing works once', async (t) => {
  const portal = await startPortal(t);
  const admin = await setupAdmin(portal);
  const member = await addMember(portal, admin);
  const device = await addDevice(portal, member);
  for (const client of [admin]) {
    for (const path of [
      `/devices/${device.id}`,
      `/devices/${device.id}/account`,
      `/devices/${device.id}/network/profile`,
    ])
      assert.equal((await client.get(path)).status, 404, path);
    assert.equal((await client.delete(`/devices/${device.id}`)).status, 404);
  }
  const account = await member.get(`/devices/${device.id}/account`);
  assert.equal(account.status, 503, 'no engine is configured');

  const { session, response } = await uploadPairing(member, device.id);
  assert.equal(response.status, 200);
  const status = (await member.get(`/devices/${device.id}/pairing-session/${session.id}`)).body;
  assert.deepEqual(status, { used: true, expired: false });
  const again = new FormData();
  again.set('pairing', new Blob(['x']), 'p.plist');
  const reused = await member.request('POST', `/pairing/${session.id}/upload`, {
    form: again,
    headers: { 'X-Pairing-Token': session.token },
  });
  assert.deepEqual([reused.status, reused.body.code], [410, 'pairing_expired']);
  const fresh = (await member.post(`/devices/${device.id}/pairing-session`, {})).body;
  const bad = new FormData();
  bad.set('pairing', new Blob(['not a plist']), 'p.plist');
  const rejected = await member.request('POST', `/pairing/${fresh.id}/upload`, {
    form: bad,
    headers: { 'X-Pairing-Token': fresh.token },
  });
  assert.equal(rejected.body.code, 'bad_pairing');

  const profile = await member.get(`/devices/${device.id}/network/profile`);
  assert.match(profile.headers.get('content-disposition'), /Sidewake\.conf/);
  const text = profile.body.toString();
  assert.match(text, /Address = 10\.77\.0\.2\/32/);
  await member.post(`/devices/${device.id}/network`, {});
  assert.equal((await member.get(`/devices/${device.id}/network/profile`)).body.toString(), text);
  assert.match((await member.get(`/devices/${device.id}/network/qr`)).body.toString(), /<svg/);

  const renamed = await member.patch(`/devices/${device.id}`, { name: 'Work phone' });
  assert.equal(renamed.body.device.name, 'Work phone');
  assert.equal(renamed.body.device.setup.pairing, true);
  assert.equal(renamed.body.device.setup.check, false);
  assert.equal(renamed.body.device.ready, false);
  assert.equal(renamed.body.device.online, false);

  const check = (await member.post(`/devices/${device.id}/check`, {})).body.job;
  assert.equal((await member.post(`/devices/${device.id}/check`, {})).body.job.id, check.id);
  for (let i = 0; i < 9; i += 1)
    assert.equal((await member.post('/devices', { name: `Phone ${i}` })).status, 201);
  assert.equal((await member.post('/devices', { name: 'One more' })).status, 409);
  assert.equal((await member.delete(`/devices/${device.id}`)).status, 200);
  const state = (await member.get('/state')).body;
  assert.equal(state.jobs.find((job) => job.id === check.id).status, 'cancelled');
  assert.equal(state.devices.length, 9);
});

test('the team: roles, password changes, reset links and disabling', async (t) => {
  const portal = await startPortal(t);
  const admin = await setupAdmin(portal);
  const member = await addMember(portal, admin);
  assert.equal((await member.get('/team')).status, 403);
  assert.equal((await member.get('/admin/apps')).status, 403);
  assert.equal((await member.get('/admin/imports')).status, 403);
  assert.deepEqual((await member.get('/progress')).body, { jobs: [], imports: [] });
  const { members } = (await admin.get('/team')).body;
  assert.deepEqual(
    members.map((item) => [item.name, item.role, item.devices]),
    [
      ['Sam', 'member', 0],
      ['Test admin', 'admin', 0],
    ],
  );
  const sam = members[0];
  const duplicate = await admin.post('/team', {
    name: 'Sam',
    email: sam.email,
    password: PASSWORD,
  });
  assert.equal(duplicate.status, 409);

  const change = await member.post('/account/password', {
    current_password: 'wrong-password-here',
    password: 'a-new-password-1',
  });
  assert.equal(change.status, 400);
  assert.equal(
    (
      await member.post('/account/password', {
        current_password: PASSWORD,
        password: 'a-new-password-1',
      })
    ).status,
    200,
  );
  assert.equal((await member.get('/state')).status, 401, 'every session ends');

  const link = (await admin.post(`/team/${sam.id}/reset-link`, {})).body;
  assert.ok(Date.parse(link.expires_at) > Date.now());
  const token = link.path.split('#')[1];
  const visitor = portal.client();
  assert.equal(
    (await visitor.post('/account/reset', { token, password: 'a-new-password-2' })).status,
    200,
  );
  assert.equal((await visitor.post('/account/reset', { token, password: PASSWORD })).status, 400);

  const login = { email: sam.email, password: 'a-new-password-2' };
  assert.equal((await member.post('/login', login)).status, 200);
  const disabled = await admin.patch(`/team/${sam.id}/access`, { disabled: true });
  assert.equal(disabled.body.member.disabled, true);
  assert.equal((await member.get('/state')).status, 401);
  assert.equal((await member.post('/login', login)).status, 401);
  const owner = members[1];
  assert.equal((await admin.patch(`/team/${owner.id}/access`, { disabled: true })).status, 409);
});

test('security headers and the built web app', async (t) => {
  const portal = await startPortal(t);
  const response = await portal.client().get('/session');
  const csp = response.headers.get('content-security-policy');
  for (const rule of [
    "img-src 'self' data: blob:",
    "style-src 'self' 'unsafe-inline'",
    "font-src 'self'",
    "connect-src 'self'",
    "script-src 'self'",
  ])
    assert.ok(csp.includes(rule), rule);
  assert.equal(response.headers.get('cache-control'), 'no-store');
});
