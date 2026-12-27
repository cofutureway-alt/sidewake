import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync } from 'node:fs';
import { Readable } from 'node:stream';
import { buildIpa, makePng } from '../../helpers/sample-ipa.mjs';
import { body, phase, serve, setup, until, upload } from './support.mjs';

const sample = (options) => buildIpa({ icon: makePng(120), extensions: ['Widget'], ...options });

test('an upload is read and reports everything from the IPA', async (t) => {
  const { imports } = setup(t);
  const data = sample({ name: 'Team', version: '2.0', build: '5' });
  const id = await upload(imports, data);
  const ready = await phase(imports, id, 'ready');
  assert.equal(ready.bytes, data.length);
  assert.equal(ready.total, data.length);
  assert.equal(ready.match, null);
  const { icon_url: iconUrl, ...metadata } = ready.metadata;
  assert.match(iconUrl, new RegExp(`^/api/admin/imports/${id}/icon\\?v=`));
  assert.deepEqual(metadata, {
    name: 'Team',
    bundle: 'com.example.sample',
    version: '2.0',
    build: '5',
    min_ios: '16.0',
    extensions: ['Widget'],
    size: data.length,
    developer: null,
    category: 'Tools',
  });
  assert.ok(existsSync(imports.iconPath(id)));
  assert.equal(imports.list().length, 1);
  assert.equal(imports.active().length, 1);
});

test('chunks arrive in order and may be repeated', async (t) => {
  const { imports } = setup(t);
  const data = sample({ padding: 4000 });
  const { id } = imports.createFromFile({ userId: 'u', fileName: 'a.ipa', size: data.length });
  const first = data.subarray(0, 1000);
  await assert.rejects(imports.writeChunk(id, 500, body(first)), { status: 409 });
  assert.equal((await imports.writeChunk(id, 0, body(first))).bytes, 1000);
  assert.equal((await imports.writeChunk(id, 0, body(first))).bytes, 1000);
  await assert.rejects(imports.writeChunk(id, 500, body(first)), { status: 409 });
  await assert.rejects(imports.writeChunk(id, 1000, body(Buffer.alloc(data.length))), {
    status: 413,
  });
  const broken = new Readable({
    read() {
      this.push(Buffer.alloc(100));
      this.destroy(new Error('connection lost'));
    },
  });
  await assert.rejects(imports.writeChunk(id, 1000, broken), { status: 400 });
  assert.equal(imports.get(id).bytes, 1000);
  await imports.writeChunk(id, 1000, body(data.subarray(1000)));
  await phase(imports, id, 'ready');
  // The last chunk again, after the file is complete.
  await imports.writeChunk(id, 1000, body(data.subarray(1000)));
});

test('refuses chunks over 8 MiB and wrong files', async (t) => {
  const { imports } = setup(t);
  const size = 9 * 1024 ** 2;
  const { id } = imports.createFromFile({ userId: 'u', fileName: 'a.ipa', size });
  await assert.rejects(imports.writeChunk(id, 0, body(Buffer.alloc(size))), { status: 413 });
  assert.equal(imports.get(id).bytes, 0);
  assert.throws(() => imports.createFromFile({ userId: 'u', fileName: 'a.zip', size: 5 }), {
    status: 400,
  });
  assert.throws(() => imports.createFromFile({ userId: 'u', fileName: 'a.ipa', size: 2 ** 31 }), {
    status: 413,
  });
  assert.throws(() => imports.get('nothing'), { status: 404 });
});

test('a file that is not an app fails with a sentence and is removed', async (t) => {
  const { imports, paths } = setup(t);
  const id = await upload(imports, Buffer.from('not a zip archive at all'));
  const failed = await phase(imports, id, 'failed');
  assert.match(failed.error, /not an IPA/);
  assert.equal(failed.metadata, null);
  assert.deepEqual(readdirSync(paths.imports), []);
  await assert.rejects(imports.publish(id, {}, 'u'), { status: 409 });
});

test('publishes a new app, then a new version, and checks the bundle', async (t) => {
  const { imports, catalog, paths, events } = setup(t);
  const first = await upload(imports, sample());
  await phase(imports, first, 'ready');
  const published = await imports.publish(first, { name: 'Renamed', notes: 'First' }, 'boss');
  assert.equal(published.app.name, 'Renamed');
  assert.ok(published.version_id);
  const [, input] = catalog.calls[0];
  assert.deepEqual(input.fields, {
    name: 'Renamed',
    subtitle: '',
    description: '',
    category: 'Tools',
    published: true,
    featured: false,
  });
  assert.equal(input.source, 'file');
  assert.equal(input.notes, 'First');
  assert.throws(() => imports.get(first), { status: 404 });
  assert.deepEqual(readdirSync(paths.imports), []);
  assert.equal(events.length, 1);

  const second = await upload(imports, sample());
  const same = await phase(imports, second, 'ready');
  assert.deepEqual(same.match, {
    app_id: published.app.id,
    name: 'Renamed',
    latest_version: '1.0',
    same_version: true,
  });
  await assert.rejects(imports.publish(second, {}, 'boss'), { status: 409, code: 'bundle_exists' });
  await imports.publish(second, { app_id: published.app.id, make_latest: false }, 'boss');
  assert.equal(catalog.calls[1][0], 'addVersion');
  assert.equal(catalog.calls[1][1].makeLatest, false);
  assert.equal(catalog.calls[1][1].published, true);

  const other = await upload(imports, sample({ bundle: 'com.example.other', version: '9' }));
  await phase(imports, other, 'ready');
  await assert.rejects(imports.publish(other, { app_id: published.app.id }, 'boss'), {
    status: 409,
    code: 'bundle_mismatch',
  });
  assert.equal(imports.get(other).phase, 'ready');
});

test('auto publish creates the app, then adds versions to it', async (t) => {
  const { imports, catalog } = setup(t);
  await upload(imports, sample(), { autoPublish: true });
  await upload(imports, sample({ version: '1.1' }), { autoPublish: true });
  await until(() => catalog.calls.length === 2 && imports.list().length === 0);
  assert.deepEqual(
    catalog.calls.map(([name]) => name),
    ['createApp', 'addVersion'],
  );
});

test('a failed auto publish leaves the import ready', async (t) => {
  const { imports, catalog } = setup(t);
  catalog.createApp = () => {
    throw new Error('disk trouble');
  };
  const id = await upload(imports, sample(), { autoPublish: true });
  const found = await until(() => imports.get(id).error && imports.get(id));
  assert.equal(found.phase, 'ready');
  assert.match(found.error, /could not be published/);
});

test('downloads a link, keeps only the host and clears the url', async (t) => {
  const { imports, db } = setup(t);
  const data = sample();
  const origin = await serve(t, (req, res) => {
    res.writeHead(200, {
      'content-length': data.length,
      'content-disposition': 'attachment; filename="Team.ipa"',
    });
    res.end(data);
  });
  const created = imports.createFromLink({ userId: 'u', url: `${origin}/get?token=secret` });
  assert.equal(created.phase, 'receiving');
  assert.equal(created.source, 'link');
  const ready = await phase(imports, created.id, 'ready');
  assert.equal(ready.file_name, 'Team.ipa');
  assert.equal(ready.total, data.length);
  const row = db.prepare('SELECT * FROM imports').get();
  assert.equal(row.url, null);
  assert.equal(row.source_host, '127.0.0.1');
  assert.doesNotMatch(JSON.stringify(row), /secret/);
});

test('a failing link reports why and forgets the url', async (t) => {
  const { imports, db } = setup(t);
  const origin = await serve(t, (req, res) => res.writeHead(404).end());
  const { id } = imports.createFromLink({ userId: 'u', url: `${origin}/a.ipa` });
  assert.match((await phase(imports, id, 'failed')).error, /no file/);
  assert.equal(db.prepare('SELECT url FROM imports').get().url, null);
  assert.throws(() => imports.createFromLink({ userId: 'u', url: 'ftp://x/a' }), { status: 400 });
});

test('private links are refused unless the setting allows them', async (t) => {
  const { imports } = setup(t, { allowPrivateLinks: false });
  const { id } = imports.createFromLink({ userId: 'u', url: 'http://127.0.0.1:1/a.ipa' });
  assert.match((await phase(imports, id, 'failed')).error, /private or local network/);
});

test('two downloads run at once, the rest wait, and removing stops them', async (t) => {
  const { imports, paths } = setup(t);
  let requests = 0;
  const origin = await serve(t, (req, res) => {
    requests += 1;
    res.writeHead(200, { 'content-length': 100000 });
    res.write('PK\u0003\u0004');
  });
  const ids = [1, 2, 3].map(
    (n) => imports.createFromLink({ userId: 'u', url: `${origin}/${n}.ipa` }).id,
  );
  await until(() => requests === 2);
  await new Promise((done) => setTimeout(done, 100));
  assert.equal(requests, 2);
  assert.equal(imports.get(ids[2]).bytes, 0);
  assert.equal(imports.get(ids[2]).phase, 'receiving');
  await imports.remove(ids[0]);
  await until(() => requests === 3);
  await imports.remove(ids[1]);
  await imports.remove(ids[2]);
  assert.equal(imports.list().length, 0);
  assert.deepEqual(readdirSync(paths.imports), []);
});

test('a restart resumes links, keeps recent uploads and drops old entries', async (t) => {
  const env = setup(t);
  const { db } = env;
  const data = sample();
  let complete = false;
  let requests = 0;
  const origin = await serve(t, (req, res) => {
    requests += 1;
    res.writeHead(200, { 'content-length': data.length });
    if (complete) res.end(data);
    else res.write(data.subarray(0, 100));
  });
  const link = env.imports.createFromLink({ userId: 'u', url: `${origin}/a.ipa` }).id;
  const half = env.imports.createFromFile({ userId: 'u', fileName: 'h.ipa', size: data.length }).id;
  await env.imports.writeChunk(half, 0, body(data.subarray(0, 300)));
  const stale = env.imports.createFromFile({ userId: 'u', fileName: 's.ipa', size: 10 }).id;
  const broken = await upload(env.imports, Buffer.from('junk'));
  await phase(env.imports, broken, 'failed');
  await until(() => requests === 1);
  await env.imports.stop();
  assert.ok(db.prepare('SELECT url FROM imports WHERE id=?').get(link).url);

  const age = (id, days) =>
    db
      .prepare('UPDATE imports SET updated_at=? WHERE id=?')
      .run(new Date(Date.now() - days * 86_400_000).toISOString(), id);
  age(stale, 2);
  age(broken, 8);
  complete = true;
  const restarted = env.open();
  restarted.start();
  assert.throws(() => restarted.get(stale), { status: 404 });
  assert.throws(() => restarted.get(broken), { status: 404 });
  assert.equal(restarted.get(half).bytes, 300);
  await restarted.writeChunk(half, 300, body(data.subarray(300)));
  await phase(restarted, half, 'ready');
  assert.equal((await phase(restarted, link, 'ready')).bytes, data.length);
  assert.equal(
    readdirSync(env.paths.imports).some((name) => name.endsWith('.part')),
    false,
  );
});

test('an import cancelled while it is read is not published', async (t) => {
  const { imports, catalog } = setup(t);
  const id = await upload(imports, sample(), { autoPublish: true });
  await imports.remove(id);
  assert.equal(catalog.calls.length, 0);
  assert.equal(imports.list().length, 0);
});
