import test from 'node:test';
import assert from 'node:assert/strict';
import { startFakeEngine } from '../helpers/fake-engine.mjs';
import {
  addDevice,
  addMember,
  publishIpa,
  runJob,
  setupAdmin,
  startPortal,
} from '../helpers/portal.mjs';

const BUNDLE = 'com.example.chat';

async function world(t, engineOptions) {
  const engine = await startFakeEngine(t, engineOptions);
  const portal = await startPortal(t, { engine });
  const admin = await setupAdmin(portal);
  const first = await publishIpa(admin, {
    bundle: BUNDLE,
    name: 'Chat',
    version: '1.0',
    extensions: ['Share'],
  });
  const member = await addMember(portal, admin);
  const device = await addDevice(portal, member);
  const install = (extra = {}) =>
    member.post('/jobs', { kind: 'install', device_id: device.id, app_id: first.app.id, ...extra });
  const state = async () => (await member.get('/state')).body;
  return {
    engine,
    portal,
    admin,
    member,
    device,
    app: first.app,
    v1: first.version_id,
    install,
    state,
  };
}

test('install runs from probe to a verified installation with live progress', async (t) => {
  const w = await world(t);
  const created = await w.install();
  assert.equal(created.status, 202, JSON.stringify(created.body));
  let job = created.body.job;
  assert.deepEqual(
    [job.status, job.phase, job.waiting_for, job.progress, job.can_cancel],
    ['waiting', 'waiting', 'queue', null, true],
  );
  assert.deepEqual(job.version, { id: w.v1, version: '1.0' });
  assert.equal((await w.install()).body.job.id, job.id, 'a repeated request returns the same job');

  await w.portal.tick();
  const progress = async () => (await w.member.get('/progress')).body;
  job = (await progress()).jobs[0];
  assert.deepEqual([job.status, job.phase, job.progress.estimated], ['running', 'preparing', true]);
  w.engine.finish(w.device.profile);
  await w.portal.tick();
  job = (await progress()).jobs[0];
  assert.equal(job.can_cancel, false, 'the phone is about to receive the app');
  assert.equal((await w.member.post(`/jobs/${job.id}/cancel`, {})).status, 409);
  const sent = w.engine.calls.find((call) => call.path === '/api/team/install');
  assert.ok(sent.headers['x-etsawaa-operation']);
  assert.equal(sent.headers['x-sidewake-operation'], sent.headers['x-etsawaa-operation']);
  assert.equal(sent.headers['x-sidewake-extensions'], 'all');

  w.engine.log(w.device.profile, 'Signing the IPA with the configured Apple ID…');
  await w.portal.tick();
  assert.equal((await progress()).jobs[0].phase, 'signing');
  w.engine.log(
    w.device.profile,
    'Packing the signed app into an IPA and installing over Wi-Fi…',
    'Installation progress: 10% (2s)',
    'Installation progress: 20% (4s)',
  );
  await w.portal.tick();
  const calls = w.engine.calls.length;
  job = (await progress()).jobs[0];
  assert.equal(w.engine.calls.length, calls, 'progress never calls the engine');
  assert.equal(job.phase, 'sending');
  assert.equal(job.progress.estimated, false);
  assert.ok(job.progress.percent > 22 && job.progress.percent < 82);
  assert.ok(job.progress.bytes_sent > 0 && job.progress.bytes_sent < job.progress.bytes_total);
  assert.ok(job.progress.eta_seconds > 0);

  w.engine.finish(w.device.profile, { bundle: BUNDLE });
  await w.portal.tick();
  const state = await w.state();
  job = state.jobs[0];
  assert.deepEqual([job.status, job.phase, job.progress], ['succeeded', 'done', null]);
  assert.match(job.message, /Chat is installed on Sam's iPhone\./);
  assert.ok(job.finished_at);
  const [installation] = state.installations;
  assert.equal(installation.version_id, w.v1);
  assert.equal(installation.version, '1.0');
  assert.ok(installation.installed_at);
  assert.equal(installation.update_available, false);
  assert.equal(state.notifications[0].title, 'Chat is installed');
  assert.equal(state.notifications[0].app_id, w.app.id);
  assert.equal(state.unread, 1);
  assert.equal((await w.member.post('/notifications/read', {})).body.unread, 0);
  assert.equal(state.devices[0].ready, true);
  assert.equal(state.devices[0].online, true);
  assert.equal(state.devices[0].ios_version, '18.2');
});

test('versions: updates are announced, older ones install, renewals keep the version', async (t) => {
  const w = await world(t);
  await w.install();
  await runJob(w.portal, w.engine, w.device, { bundle: BUNDLE, days: 7 });
  const second = await publishIpa(
    w.admin,
    { bundle: BUNDLE, name: 'Chat', version: '2.0' },
    { app_id: w.app.id },
  );
  let state = await w.state();
  assert.equal(state.installations[0].update_available, true);
  assert.equal(state.apps[0].latest.version, '2.0');

  const renew = await w.member.post('/jobs', {
    kind: 'renew',
    device_id: w.device.id,
    app_id: w.app.id,
  });
  assert.equal(renew.status, 202, JSON.stringify(renew.body));
  assert.deepEqual(renew.body.job.version, { id: w.v1, version: '1.0' });
  await runJob(w.portal, w.engine, w.device, { bundle: BUNDLE, days: 9 });
  state = await w.state();
  assert.equal(state.jobs[0].status, 'succeeded', state.jobs[0].message);
  assert.equal(state.installations[0].version, '1.0');
  assert.equal(state.installations[0].version_id, w.v1);

  const update = await w.install();
  assert.equal(update.body.job.version.id, second.version_id);
  assert.equal(update.body.job.from_version, '1.0');
  assert.equal((await w.install({ version_id: w.v1 })).status, 409, 'another version is active');
  await runJob(w.portal, w.engine, w.device, { bundle: BUNDLE, days: 10 });
  state = await w.state();
  assert.equal(state.installations[0].version, '2.0');
  assert.equal(state.installations[0].update_available, false);

  const older = await w.install({ version_id: w.v1 });
  assert.equal(older.body.job.version.version, '1.0');
  await runJob(w.portal, w.engine, w.device, { bundle: BUNDLE, days: 11 });
  state = await w.state();
  assert.equal(state.installations[0].version, '1.0');
  assert.equal(state.installations[0].update_available, true);
});

test('a renewal without an app, or of an app that is not installed, is refused', async (t) => {
  const w = await world(t);
  const bare = await w.member.post('/jobs', { kind: 'renew', device_id: w.device.id });
  assert.equal(bare.status, 400);
  const missing = await w.member.post('/jobs', {
    kind: 'renew',
    device_id: w.device.id,
    app_id: w.app.id,
  });
  assert.equal(missing.status, 409);
  assert.match(missing.body.error, /Chat is not installed on Sam's iPhone/);
});

test('failures explain the cause; retry keeps the version and the extension choice', async (t) => {
  const w = await world(t);
  const created = await w.install({ version_id: w.v1, without_extensions: true });
  w.portal.wake();
  await w.portal.tick();
  w.engine.finish(w.device.profile);
  await w.portal.tick();
  const sent = w.engine.calls.find((call) => call.path === '/api/team/install');
  assert.equal(sent.headers['x-etsawaa-extensions'], 'none');
  w.engine.log(w.device.profile, 'Error: Developer Mode is disabled');
  w.engine.finish(w.device.profile, { ok: false });
  await w.portal.tick();
  let job = (await w.state()).jobs[0];
  assert.equal(job.status, 'failed');
  assert.match(job.message, /Developer Mode is off on Sam's iPhone/);
  assert.equal(job.can_retry, true);
  await publishIpa(w.admin, { bundle: BUNDLE, version: '2.0' }, { app_id: w.app.id });
  const retried = await w.member.post(`/jobs/${created.body.job.id}/retry`, {});
  assert.equal(retried.status, 202, JSON.stringify(retried.body));
  assert.equal(retried.body.job.version.id, w.v1);
  assert.equal(retried.body.job.without_extensions, true);
  const cancelled = await w.member.post(`/jobs/${retried.body.job.id}/cancel`, {});
  assert.equal(cancelled.body.job.status, 'cancelled');
  job = cancelled.body.job;
  assert.equal(job.can_cancel, false);
});

test('a missing version file fails with a clear message', async (t) => {
  const w = await world(t);
  await w.install();
  w.portal.db.prepare('UPDATE app_versions SET file=?').run('nowhere.ipa');
  await w.portal.tick();
  w.engine.finish(w.device.profile);
  await w.portal.tick();
  const [job] = (await w.state()).jobs;
  assert.equal(job.status, 'failed');
  assert.match(job.message, /file of Chat is missing/);
});

test('waiting states name what is missing', async (t) => {
  const w = await world(t);
  const other = (await w.member.post('/devices', { name: 'Spare' })).body.device;
  const request = () =>
    w.member.post('/jobs', { kind: 'install', device_id: other.id, app_id: w.app.id });
  await request();
  const waiting = async () => {
    w.portal.wake();
    await w.portal.tick();
    return (await w.state()).jobs[0];
  };
  assert.equal((await waiting()).waiting_for, 'pairing');
  const { uploadPairing } = await import('../helpers/portal.mjs');
  await uploadPairing(w.member, other.id);
  assert.equal((await waiting()).waiting_for, 'network');
  await w.member.post(`/devices/${other.id}/network`, {});
  w.portal.applyVpn();
  w.engine.profile(`device-${other.id}`).account.ready = false;
  const job = await waiting();
  assert.equal(job.waiting_for, 'account');
  assert.equal(job.progress, null);
  w.engine.vault = false;
  assert.equal((await waiting()).waiting_for, 'service');
});

test('device detail, Apple sign-in, code and the account cache', async (t) => {
  const w = await world(t, { product: 'Etsawaa Team Apps' });
  const path = `/devices/${w.device.id}`;
  w.engine.finish = w.engine.finish.bind(w.engine);
  const profile = w.engine.profile(w.device.profile);
  profile.apps = [
    {
      bundle: `${BUNDLE}.TEAM123456`,
      label: 'Chat',
      expires: '2030-01-01T00:00:00Z',
      members: [{ bundle: `${BUNDLE}.share`, label: 'Share', expires: '2030-01-01T00:00:00Z' }],
    },
  ];
  let detail = (await w.member.get(path)).body;
  assert.equal(detail.pairing.done, true);
  assert.equal(detail.network.applied, true);
  assert.equal(detail.account.phase, 'idle');
  assert.equal(detail.apps[0].app_id, w.app.id);
  assert.equal(detail.apps[0].version, null, 'no version is invented');
  assert.equal(detail.apps[0].expires_at, '2030-01-01T00:00:00.000Z');
  assert.equal(detail.apps[0].extensions[0].name, 'Share');

  const fetches = () => w.engine.calls.filter((call) => call.path === '/api/team/account').length;
  const account = (await w.member.get(`${path}/account`)).body;
  assert.deepEqual(account.limits, { installed_apps: 3, app_ids: 10, certificates: 2 });
  assert.equal(account.kind, 'free');
  assert.equal(account.app_ids.items[0].expires_at, null);
  await w.member.get(`${path}/account`);
  assert.equal(fetches(), 1);
  await w.member.get(`${path}/account?refresh=1`);
  assert.equal(fetches(), 2);

  const login = await w.member.post(`${path}/apple/login`, {
    apple_id: 'sam@example.invalid',
    password: 'not-a-real-password',
  });
  assert.equal(login.status, 202, JSON.stringify(login.body));
  await w.member.get(`${path}/account`);
  assert.equal(fetches(), 3, 'signing in drops the cached account');
  detail = (await w.member.get(path)).body;
  assert.equal(detail.account.phase, 'needs_code');
  assert.equal((await w.member.post(`${path}/apple/code`, { code: '12' })).status, 400);
  assert.equal((await w.member.post(`${path}/apple/code`, { code: '123456' })).status, 200);
  await w.member.get(`${path}/account`);
  assert.equal(fetches(), 4);
  assert.equal((await w.member.post(`${path}/apple/resend`, {})).status, 200);
  assert.equal((await w.member.post(`${path}/apple/logout`, {})).status, 200);
  await w.member.get(`${path}/account`);
  assert.equal(fetches(), 5);

  assert.equal((await w.admin.get(path)).status, 404, 'only the owner reads a device');
  assert.equal((await w.admin.get(`${path}/account`)).status, 404);
});

test('operations overview, probe and unpairing with engine clean-up', async (t) => {
  const w = await world(t);
  const check = await w.member.post(`/devices/${w.device.id}/check`, {});
  assert.equal(check.status, 202);
  assert.equal(check.body.job.app, null);
  w.portal.wake();
  await w.portal.tick();
  assert.equal((await w.state()).jobs[0].phase, 'checking');
  w.engine.finish(w.device.profile);
  await w.portal.tick();
  assert.equal((await w.state()).jobs[0].status, 'succeeded');

  const runtime = (await w.admin.get('/admin/runtime')).body;
  assert.equal(runtime.counts.members, 2);
  assert.equal(runtime.counts.devices, 1);
  assert.equal(runtime.counts.devices_online, 1);
  assert.equal(runtime.counts.apps, 1);
  assert.equal(runtime.jobs[0].owner, 'Sam');
  assert.equal(runtime.devices[0].owner, 'Sam');
  assert.ok(runtime.storage.files >= 2 && runtime.storage.bytes > 0);
  assert.equal((await w.member.get('/admin/runtime')).status, 403);
  assert.deepEqual((await w.admin.post('/admin/runtime/probe', {})).body.ok, true);
  w.engine.product = 'Something else';
  assert.equal((await w.admin.post('/admin/runtime/probe', {})).body.ok, false);
  w.engine.product = 'Sidewake';

  assert.equal((await w.member.delete(`/devices/${w.device.id}`)).status, 200);
  await w.portal.tick();
  assert.ok(w.engine.calls.some((call) => call.path === '/api/team/revoke'));
  assert.equal((await w.state()).devices.length, 0);
});

test('a retry never joins the install of another version', async (t) => {
  const w = await world(t);
  const next = await publishIpa(w.admin, { bundle: BUNDLE, version: '2.0' }, { app_id: w.app.id });
  const first = (await w.install({ version_id: w.v1 })).body.job;
  assert.equal((await w.member.post(`/jobs/${first.id}/cancel`, {})).status, 200);
  const second = (await w.install({ version_id: next.version_id })).body.job;
  const retry = await w.member.post(`/jobs/${first.id}/retry`, {});
  assert.deepEqual([retry.status, retry.body.code], [409, 'another_version']);
  await w.member.post(`/jobs/${second.id}/cancel`, {});
  const again = await w.member.post(`/jobs/${first.id}/retry`, {});
  assert.equal(again.body.job.version.id, w.v1);
});
