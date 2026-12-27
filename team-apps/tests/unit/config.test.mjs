import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { loadConfig } from '../../server/config/config.mjs';
import { readEnv } from '../../server/config/legacy.mjs';
import { databasePath } from '../../server/db/database.mjs';

const folder = (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'sidewake-config-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};

test('new names win and earlier names still work', () => {
  const env = { ETSAWAA_ORIGIN: 'old', SIDEWAKE_ORIGIN: 'new', ETSAWAA_WG_PREFIX: '10.1.2' };
  assert.equal(readEnv('ORIGIN', '', env), 'new');
  assert.equal(readEnv('WG_PREFIX', 'x', env), '10.1.2');
  assert.equal(readEnv('SETUP_TOKEN', 'fallback', env), 'fallback');
});

test('an existing .env keeps working in production', (t) => {
  const cwd = folder(t);
  const config = loadConfig(
    {
      NODE_ENV: 'production',
      ETSAWAA_DATA_DIR: 'data',
      ETSAWAA_MASTER_KEY: randomBytes(32).toString('base64'),
      ETSAWAA_SETUP_TOKEN: 'token',
      ETSAWAA_ORIGIN: 'https://apps.example.invalid',
    },
    { cwd },
  );
  assert.equal(config.paths.root, join(cwd, 'data'));
  assert.equal(config.paths.imports, join(cwd, 'data', 'imports'));
  assert.equal(config.trustProxy, 'loopback');
});

test('production refuses to start without its secrets or HTTPS', (t) => {
  const cwd = folder(t);
  const env = { NODE_ENV: 'production', SIDEWAKE_MASTER_KEY: randomBytes(32).toString('base64') };
  assert.throws(() => loadConfig({ NODE_ENV: 'production' }, { cwd }), /SETUP_TOKEN|MASTER_KEY/);
  assert.throws(() => loadConfig(env, { cwd }), /SETUP_TOKEN/);
  assert.throws(
    () => loadConfig({ ...env, SIDEWAKE_SETUP_TOKEN: 't', SIDEWAKE_ORIGIN: 'http://x' }, { cwd }),
    /HTTPS/,
  );
});

test('a database from before the rename is used in place', (t) => {
  const dir = folder(t);
  assert.equal(databasePath(dir), join(dir, 'sidewake.sqlite'));
  writeFileSync(join(dir, 'etsawaa.sqlite'), '');
  assert.equal(databasePath(dir), join(dir, 'etsawaa.sqlite'));
  writeFileSync(join(dir, 'sidewake.sqlite'), '');
  assert.equal(databasePath(dir), join(dir, 'sidewake.sqlite'));
});

test('server, scripts and tests contain no Arabic text', () => {
  const arabic = new RegExp('[\\u0600-\\u06ff\\u0750-\\u077f\\ufb50-\\ufdff\\ufe70-\\ufefc]');
  const found = [];
  for (const root of ['server', 'scripts', 'tests'])
    for (const name of readdirSync(root, { recursive: true }))
      if (name.endsWith('.mjs') && arabic.test(readFileSync(join(root, name), 'utf8')))
        found.push(join(root, name));
  // The guide builder belongs to another part of the project.
  assert.deepEqual(
    found.filter((path) => !/build-guide|verify-delivery/.test(path)),
    [],
  );
});
