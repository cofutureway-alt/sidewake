import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import sharp from 'sharp';
import { addMember, publishIpa, setupAdmin, startPortal } from '../helpers/portal.mjs';
import { makePng } from '../helpers/sample-ipa.mjs';

const BUNDLE = 'com.example.notes';

async function library(t) {
  const portal = await startPortal(t);
  const admin = await setupAdmin(portal);
  const member = await addMember(portal, admin);
  const first = await publishIpa(admin, {
    bundle: BUNDLE,
    name: 'Notes',
    version: '1.0',
    extensions: ['Widget'],
  });
  const second = await publishIpa(
    admin,
    { bundle: BUNDLE, name: 'Notes', version: '1.1' },
    { app_id: first.app.id },
  );
  const apps = async (client = member) => (await client.get('/state')).body.apps;
  return {
    portal,
    admin,
    member,
    app: first.app,
    v1: first.version_id,
    v2: second.version_id,
    apps,
  };
}

const iconForm = (bytes, name = 'icon.png') => {
  const form = new FormData();
  form.set('icon', new Blob([bytes]), name);
  return form;
};

test('versions can be edited, hidden, chosen as latest and removed', async (t) => {
  const w = await library(t);
  const [app] = await w.apps();
  assert.equal(app.name, 'Notes');
  assert.equal(app.category, 'Tools');
  assert.deepEqual(
    app.versions.map((v) => [v.version, v.is_latest]),
    [
      ['1.1', true],
      ['1.0', false],
    ],
  );
  assert.deepEqual(app.versions[1].extensions, ['Widget']);
  const path = `/admin/apps/${w.app.id}`;
  const hidden = await w.admin.patch(`${path}/versions/${w.v2}`, {
    published: false,
    notes: 'Broken',
  });
  assert.equal(hidden.body.app.latest.version, '1.0');
  assert.equal(hidden.body.app.versions.length, 2);
  assert.equal((await w.apps())[0].versions.length, 1, 'members see published versions only');
  assert.equal((await w.admin.patch(path, { latest_version_id: w.v2 })).status, 409);
  await w.admin.patch(`${path}/versions/${w.v2}`, { published: true });
  const rolled = await w.admin.patch(path, { latest_version_id: w.v1 });
  assert.equal(rolled.body.app.latest.version, '1.0');

  const removed = await w.admin.delete(`${path}/versions/${w.v1}`);
  assert.equal(removed.status, 200, JSON.stringify(removed.body));
  assert.equal(removed.body.app.latest.version, '1.1');
  assert.equal(readdirSync(w.portal.config.paths.ipas).length, 1);
  assert.equal((await w.admin.delete(`${path}/versions/${w.v2}`)).status, 409, 'the only version');
});

test('details, publication and the icon', async (t) => {
  const w = await library(t);
  const path = `/admin/apps/${w.app.id}`;
  const edited = await w.admin.patch(path, {
    name: 'Team notes',
    subtitle: 'Shared',
    category: 'Productivity',
    featured: true,
    published: false,
  });
  assert.equal(edited.body.app.name, 'Team notes');
  assert.deepEqual(await w.apps(), []);
  assert.equal((await w.member.get(`/apps/${w.app.id}/icon`)).status, 404);
  assert.equal((await w.admin.get(`/apps/${w.app.id}/icon`)).status, 200);
  assert.equal((await w.admin.patch(path, { category: 'Games' })).status, 400);
  await w.admin.patch(path, { published: true });
  const before = (await w.apps())[0].icon_url;
  assert.match(before, /\/icon\?v=/);

  const jpeg = await sharp(makePng(64)).jpeg().toBuffer();
  await new Promise((done) => setTimeout(done, 5));
  const uploaded = await w.admin.request('PUT', `${path}/icon`, { form: iconForm(jpeg, 'a.jpg') });
  assert.equal(uploaded.status, 200, JSON.stringify(uploaded.body));
  assert.notEqual(uploaded.body.app.icon_url, before);
  const image = await w.member.get(`/apps/${w.app.id}/icon`);
  assert.equal((await sharp(image.body).metadata()).width, 512);
  assert.match(image.headers.get('cache-control'), /private/);

  await publishIpa(w.admin, { bundle: BUNDLE, version: '1.2' }, { app_id: w.app.id });
  const kept = await w.member.get(`/apps/${w.app.id}/icon`);
  assert.deepEqual(kept.body, image.body, 'a custom icon survives a new version');
  const reset = await w.admin.delete(`${path}/icon`);
  assert.ok(reset.body.app.icon_url);
  assert.notDeepEqual((await w.member.get(`/apps/${w.app.id}/icon`)).body, image.body);

  const svg = await w.admin.request('PUT', `${path}/icon`, {
    form: iconForm('<svg xmlns="http://www.w3.org/2000/svg"/>', 'bad.svg'),
  });
  assert.equal(svg.status, 400);
  const huge = await w.admin.request('PUT', `${path}/icon`, {
    form: iconForm(Buffer.alloc(6 * 1024 ** 2)),
  });
  assert.equal(huge.status, 413);
  assert.equal(
    readdirSync(w.portal.config.paths.uploads).length,
    0,
    'temporary uploads are removed',
  );
});

test('removing an app removes its files and waits for active requests', async (t) => {
  const w = await library(t);
  const device = (await w.member.post('/devices', { name: 'Phone' })).body.device;
  const job = (
    await w.member.post('/jobs', { kind: 'install', device_id: device.id, app_id: w.app.id })
  ).body.job;
  const path = `/admin/apps/${w.app.id}`;
  assert.equal((await w.admin.delete(path)).status, 409);
  assert.equal((await w.admin.delete(`${path}/versions/${w.v2}`)).status, 409);
  await w.member.post(`/jobs/${job.id}/cancel`, {});
  assert.equal((await w.admin.delete(path)).status, 200);
  assert.deepEqual((await w.admin.get('/admin/apps')).body.apps, []);
  assert.deepEqual(readdirSync(w.portal.config.paths.ipas), []);
  assert.deepEqual(readdirSync(w.portal.config.paths.icons), []);
  const state = (await w.member.get('/state')).body;
  assert.equal(state.jobs[0].app.icon_url, null);
  assert.equal(state.jobs[0].can_retry, false);
  const gone = await w.member.post('/jobs', {
    kind: 'install',
    device_id: device.id,
    app_id: w.app.id,
  });
  assert.equal(gone.status, 404);
});
