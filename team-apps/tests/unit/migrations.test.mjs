import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { migrate } from '../../server/db/migrations.mjs';
import { initializeDatabase } from '../../server/db/database.mjs';
import { NEUTRAL } from '../../server/db/legacy-text.mjs';
import { createOldDatabase } from '../helpers/old-database.mjs';

const ARABIC = /[\u0600-\u06ff]/;

test('an old database gains versions, English texts and keeps every record', (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  createOldDatabase(db);
  initializeDatabase(db);
  const all = (sql) => db.prepare(sql).all();
  const snapshot = () =>
    ['apps', 'app_versions', 'installations', 'jobs', 'events', 'notifications', 'devices'].map(
      (table) => all(`SELECT * FROM ${table} ORDER BY rowid`),
    );

  const apps = Object.fromEntries(all('SELECT * FROM apps').map((row) => [row.id, row]));
  assert.deepEqual(Object.keys(apps).sort(), ['chat', 'draft', 'hr', 'mail', 'odd']);
  assert.equal(apps.chat.category, 'Communication');
  assert.equal(apps.hr.category, 'People');
  assert.equal(apps.mail.category, 'Productivity');
  assert.equal(apps.draft.category, 'Tools');
  assert.equal(apps.odd.category, 'Tools');
  assert.equal(apps.chat.custom_icon, 1);

  const versions = all('SELECT * FROM app_versions');
  assert.equal(versions.length, 3, 'one for each app that has a file');
  const chat = versions.find((row) => row.app_id === 'chat');
  assert.equal(apps.chat.latest_version_id, chat.id);
  assert.deepEqual(
    [chat.version, chat.source, chat.extensions, chat.published],
    ['2.0', 'legacy', null, 1],
  );
  assert.equal(apps.draft.latest_version_id, null);

  const installations = all('SELECT * FROM installations ORDER BY app_id');
  assert.equal(installations.find((row) => row.app_id === 'chat').version_id, chat.id);
  assert.equal(installations.find((row) => row.app_id === 'mail').version_id, null);

  const jobs = Object.fromEntries(all('SELECT * FROM jobs').map((row) => [row.id, row]));
  assert.equal(jobs.done.message, 'The app was installed.');
  assert.ok(jobs.done.finished_at);
  assert.equal(jobs.detail.message, 'The request failed. Reason: certificate revoked');
  assert.equal(jobs.plain.message, NEUTRAL);
  assert.equal(all('SELECT * FROM events').length, 2);
  const [renamed, added] = all('SELECT * FROM events ORDER BY id');
  assert.deepEqual([renamed.title, renamed.detail], [NEUTRAL, 'My phone']);
  assert.deepEqual([added.title, added.detail], ['A device was added', 'My phone']);
  const notification = db.prepare('SELECT * FROM notifications').get();
  assert.equal(notification.title, 'An app needs renewal');
  assert.match(notification.detail, /^Chat on My phone expires soon/);
  assert.ok(!ARABIC.test(JSON.stringify(snapshot())), 'no stored text stays in the old language');

  const before = snapshot();
  migrate(db);
  initializeDatabase(db);
  assert.deepEqual(snapshot(), before, 'running it again changes nothing');
});

test('a fresh database starts empty', (t) => {
  const db = initializeDatabase(new DatabaseSync(':memory:'));
  t.after(() => db.close());
  assert.equal(db.prepare('SELECT count(*) AS n FROM apps').get().n, 0);
  assert.equal(db.prepare('SELECT count(*) AS n FROM app_versions').get().n, 0);
});

test('a failed migration leaves the old database as it was', (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  createOldDatabase(db);
  db.exec('CREATE TABLE app_versions(broken TEXT)');
  assert.throws(() => initializeDatabase(db));
  const columns = db
    .prepare('PRAGMA table_info(apps)')
    .all()
    .map((row) => row.name);
  assert.ok(!columns.includes('latest_version_id'));
});
