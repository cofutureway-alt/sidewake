import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { randomBytes } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { BACKUP_MAGIC } from '../../server/config/legacy.mjs';
const run = promisify(execFile);
test('encrypted backup restores to a new folder and rejects tampered authentication before extraction', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'sidewake-backup-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const source = join(root, 'source'),
    archive = join(root, 'test.backup'),
    restored = join(root, 'restored');
  mkdirSync(source);
  writeFileSync(join(source, 'test.txt'), 'only synthetic backup test data');
  const options = {
    cwd: resolve('.'),
    windowsHide: true,
    env: { ...process.env, PORT: '4399', SIDEWAKE_BACKUP_KEY: randomBytes(32).toString('base64') },
  };
  await run(
    process.execPath,
    ['scripts/backup.mjs', 'backup', `--source=${source}`, `--output=${archive}`],
    options,
  );
  const encrypted = readFileSync(archive);
  assert.ok(!encrypted.includes(Buffer.from('only synthetic')));
  await run(
    process.execPath,
    ['scripts/backup.mjs', 'restore', `--input=${archive}`, `--target=${restored}`],
    options,
  );
  assert.equal(readFileSync(join(restored, 'test.txt'), 'utf8'), 'only synthetic backup test data');
  await assert.rejects(
    run(
      process.execPath,
      ['scripts/backup.mjs', 'restore', `--input=${archive}`, `--target=${restored}`],
      options,
    ),
  );
  encrypted[encrypted.length - 1] ^= 1;
  writeFileSync(archive, encrypted);
  const invalid = join(root, 'invalid');
  await assert.rejects(
    run(
      process.execPath,
      ['scripts/backup.mjs', 'restore', `--input=${archive}`, `--target=${invalid}`],
      options,
    ),
  );
  assert.equal(existsSync(invalid), false);
});

test('a key under the earlier name still works and the file format is unchanged', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'sidewake-backup-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const source = join(root, 'source');
  mkdirSync(source);
  writeFileSync(join(source, 'test.txt'), 'synthetic');
  const env = {
    ...process.env,
    PORT: '4399',
    SIDEWAKE_BACKUP_KEY: '',
    ETSAWAA_BACKUP_KEY: randomBytes(32).toString('base64'),
  };
  const archive = join(root, 'old.etsbackup');
  await run(
    process.execPath,
    ['scripts/backup.mjs', 'backup', `--source=${source}`, `--output=${archive}`],
    { env },
  );
  assert.equal(readFileSync(archive).subarray(0, 17).toString(), BACKUP_MAGIC);
});
