// The import routes over HTTP, with the real database, library and guards.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import { openDatabase } from '../../server/db/database.mjs';
import { requireAdmin, requirePortalClient } from '../../server/http/guards.mjs';
import { mountImports } from '../../server/routes/imports.mjs';
import { createCatalog } from '../../server/services/catalog.mjs';
import { createImports } from '../../server/services/imports.mjs';
import { buildIpa, makePng } from '../helpers/sample-ipa.mjs';

async function listen(t, handler) {
  const server = createServer(handler);
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return `http://127.0.0.1:${server.address().port}`;
}

async function portal(t) {
  const root = mkdtempSync(join(tmpdir(), 'sidewake-portal-'));
  const paths = { root };
  for (const name of ['ipas', 'icons', 'imports', 'uploads']) {
    paths[name] = join(root, name);
    mkdirSync(paths[name]);
  }
  const db = openDatabase(root);
  const catalog = createCatalog({ db, paths });
  const imports = createImports({ db, paths, catalog, config: { allowPrivateLinks: true } });
  imports.start();
  const config = {};
  const app = express();
  app.use((req, res, next) => {
    const role = req.get('x-test-role');
    if (role) req.user = { id: 'user-1', role };
    next();
  });
  app.use(requirePortalClient(config));
  mountImports(app, { imports, requireAdmin });
  app.use((error, req, res, _next) =>
    res.status(error.status ?? 500).json({ error: error.message, code: error.code }),
  );
  t.after(async () => {
    await imports.stop();
    db.close();
    rmSync(root, { recursive: true, force: true });
  });
  const origin = await listen(t, app);

  async function call(method, path, { body, raw, role = 'admin', client = true } = {}) {
    const headers = {};
    if (role) headers['x-test-role'] = role;
    if (client) headers['x-sidewake-client'] = 'web';
    if (body) headers['content-type'] = 'application/json';
    if (raw) headers['content-type'] = 'application/octet-stream';
    const response = await fetch(`${origin}/api/admin${path}`, {
      method,
      headers,
      body: raw ?? (body && JSON.stringify(body)),
    });
    const type = response.headers.get('content-type') ?? '';
    const data = type.includes('json') ? await response.json() : await response.arrayBuffer();
    return { status: response.status, data };
  }

  async function ready(id) {
    for (let attempt = 0; attempt < 500; attempt += 1) {
      const { data } = await call('GET', `/imports/${id}`);
      if (data.import.phase !== 'receiving' && data.import.phase !== 'reading') return data.import;
      await new Promise((done) => setTimeout(done, 10));
    }
    throw new Error('The import did not finish');
  }

  return { call, ready, paths, catalog };
}

test('only an administrator of the portal can import', async (t) => {
  const { call } = await portal(t);
  assert.equal((await call('GET', '/imports', { role: null })).status, 401);
  assert.equal((await call('GET', '/imports', { role: 'member' })).status, 403);
  const forged = await call('POST', '/imports', { body: { url: 'https://a/b' }, client: false });
  assert.equal(forged.status, 403);
});

test('upload in chunks, read, publish', async (t) => {
  const { call, ready, paths, catalog } = await portal(t);
  const data = buildIpa({ icon: makePng(120), crushed: true, padding: 9 * 1024 ** 2 });
  const created = await call('POST', '/imports', {
    body: { file_name: 'App.ipa', size: data.length },
  });
  assert.equal(created.status, 201);
  const { id } = created.data.import;
  const step = 8 * 1024 ** 2;

  const tooBig = await call('PUT', `/imports/${id}/chunks?offset=0`, {
    raw: data.subarray(0, step + 1),
  });
  assert.equal(tooBig.status, 413);
  const early = await call('PUT', `/imports/${id}/chunks?offset=5`, { raw: data.subarray(0, 10) });
  assert.equal(early.status, 409);
  assert.equal(early.data.code, 'chunk_out_of_order');
  assert.equal((await call('PUT', `/imports/${id}/chunks`, { raw: data })).status, 400);

  for (const offset of [0, 0, step]) {
    const chunk = data.subarray(offset, offset + step);
    const answer = await call('PUT', `/imports/${id}/chunks?offset=${offset}`, { raw: chunk });
    assert.equal(answer.status, 200);
  }
  const found = await ready(id);
  assert.equal(found.phase, 'ready');
  assert.equal(found.metadata.size, data.length);

  const icon = await call('GET', `/imports/${id}/icon`);
  assert.equal(icon.status, 200);
  assert.equal(Buffer.from(icon.data).subarray(1, 4).toString(), 'PNG');
  assert.equal((await call('GET', '/imports')).data.imports.length, 1);

  const invalid = await call('POST', `/imports/${id}/publish`, { body: { category: 'Games' } });
  assert.equal(invalid.status, 400);
  const published = await call('POST', `/imports/${id}/publish`, { body: { subtitle: 'Hi' } });
  assert.equal(published.status, 201);
  assert.equal(published.data.app.subtitle, 'Hi');
  assert.equal(published.data.app.latest.id, published.data.version_id);
  assert.ok(published.data.app.icon_url);
  assert.equal((await call('GET', `/imports/${id}`)).status, 404);
  assert.deepEqual(readdirSync(paths.imports), []);
  assert.equal(readdirSync(paths.ipas).length, 1);
  assert.ok(catalog.findByBundle('com.example.sample'));
});

test('a link with auto publish adds a new version to the app', async (t) => {
  const { call, catalog } = await portal(t);
  const files = {
    '/1.ipa': buildIpa({ version: '1.0' }),
    '/2.ipa': buildIpa({ version: '2.0', build: '2' }),
  };
  const origin = await listen(t, (req, res) => res.end(files[req.url]));
  for (const [index, path] of Object.keys(files).entries()) {
    const created = await call('POST', '/imports', {
      body: { url: `${origin}${path}`, auto_publish: true },
    });
    assert.equal(created.status, 201);
    const app = () => {
      const row = catalog.findByBundle('com.example.sample');
      return row && catalog.getApp(row.id, { includeHidden: true });
    };
    for (let i = 0; i < 500 && app()?.versions.length !== index + 1; i += 1)
      await new Promise((done) => setTimeout(done, 10));
    assert.equal(app().versions.length, index + 1);
    assert.equal(app().latest.version, `${index + 1}.0`);
  }
  assert.deepEqual((await call('GET', '/imports')).data.imports, []);
});

test('bad requests and removal', async (t) => {
  const { call } = await portal(t);
  assert.equal((await call('POST', '/imports', { body: { nothing: 1 } })).status, 400);
  const link = await call('POST', '/imports', { body: { url: 'ftp://example.com/a.ipa' } });
  assert.equal(link.data.code, 'invalid_link');
  const created = await call('POST', '/imports', { body: { file_name: 'a.ipa', size: 100 } });
  const { id } = created.data.import;
  assert.equal((await call('DELETE', `/imports/${id}`)).status, 200);
  assert.equal((await call('DELETE', `/imports/${id}`)).status, 404);
});
