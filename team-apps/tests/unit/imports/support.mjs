import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { DatabaseSync } from 'node:sqlite';
import { createImports } from '../../../server/services/imports.mjs';

function fakeCatalog(library) {
  const apps = new Map();
  const calls = [];
  let counter = 0;
  const keep = (ipaPath) => {
    const target = join(library, `${(counter += 1)}.ipa`);
    copyFileSync(ipaPath, target);
    return target;
  };
  const version = (input) => ({
    id: `v${counter}`,
    version: input.metadata.version,
    build: input.metadata.build,
  });
  return {
    calls,
    apps,
    findByBundle: (bundle) => [...apps.values()].find((app) => app.bundle === bundle) ?? null,
    getApp: (id) => apps.get(id) ?? null,
    createApp(input) {
      keep(input.ipaPath);
      const added = version(input);
      const app = {
        id: `00000000-0000-4000-8000-${String(counter).padStart(12, '0')}`,
        name: input.fields.name,
        bundle: input.metadata.bundle,
        latest: added,
        versions: [added],
      };
      apps.set(app.id, app);
      calls.push(['createApp', input]);
      return { appId: app.id, versionId: added.id };
    },
    addVersion(input) {
      keep(input.ipaPath);
      const added = version(input);
      const app = apps.get(input.appId);
      app.versions.unshift(added);
      app.latest = added;
      calls.push(['addVersion', input]);
      return { appId: app.id, versionId: added.id };
    },
  };
}

export function setup(t, config = {}) {
  const root = mkdtempSync(join(tmpdir(), 'sidewake-imports-'));
  const paths = { root, imports: join(root, 'imports') };
  mkdirSync(join(root, 'library'));
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE imports(id TEXT PRIMARY KEY, user_id TEXT, source TEXT, url TEXT,
    source_host TEXT, file_name TEXT, phase TEXT, bytes INTEGER, total INTEGER, error TEXT,
    auto_publish INTEGER, metadata TEXT, icon_file TEXT, file TEXT, created_at TEXT,
    updated_at TEXT)`);
  const catalog = fakeCatalog(join(root, 'library'));
  const events = [];
  const options = {
    db,
    paths,
    catalog,
    config: { allowPrivateLinks: true, ...config },
    event: (...args) => events.push(args),
  };
  const services = [];
  const open = () => {
    const imports = createImports(options);
    services.push(imports);
    return imports;
  };
  t.after(async () => {
    for (const service of services) await service.stop();
    db.close();
    rmSync(root, { recursive: true, force: true });
  });
  return { root, paths, db, catalog, events, open, imports: open() };
}

export async function until(check, ms = 5000) {
  const end = Date.now() + ms;
  for (;;) {
    const value = check();
    if (value) return value;
    if (Date.now() > end) throw new Error('Condition was not reached in time');
    await new Promise((done) => setTimeout(done, 10));
  }
}

export const phase = (imports, id, wanted) =>
  until(() => {
    const found = imports.get(id);
    return found.phase === wanted && found;
  });

export const body = (data) => Readable.from([data]);

export async function upload(imports, data, options = {}) {
  const created = imports.createFromFile({
    userId: 'admin',
    fileName: 'App.ipa',
    size: data.length,
    ...options,
  });
  await imports.writeChunk(created.id, 0, body(data));
  return created.id;
}

export async function serve(t, handler) {
  const server = createServer(handler);
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return `http://127.0.0.1:${server.address().port}`;
}
