import { randomUUID } from 'node:crypto';
import { DEMO_APPS } from '../config/legacy.mjs';
import { tables, columns, indexes } from './schema.mjs';
import { translateLegacy } from './legacy-text.mjs';

function addColumns(db) {
  for (const [table, fields] of Object.entries(columns)) {
    const present = new Set(
      db
        .prepare(`PRAGMA table_info(${table})`)
        .all()
        .map((row) => row.name),
    );
    for (const [name, type] of Object.entries(fields))
      if (!present.has(name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${type}`);
  }
}

/* Removes only the unused design examples; uploads and anything a job refers to stay. */
function removeDemoApps(db) {
  const remove = db.prepare(`DELETE FROM apps
    WHERE id=? AND bundle=? AND sample=1 AND file IS NULL
      AND NOT EXISTS (SELECT 1 FROM jobs WHERE jobs.app_id=apps.id)
      AND NOT EXISTS (SELECT 1 FROM app_versions WHERE app_versions.app_id=apps.id)`);
  for (const [id, bundle] of DEMO_APPS) remove.run(id, bundle);
}

// The categories of the first release, in the order: productivity, people, communication, tools.
const OLD_CATEGORIES = [
  ['\u0627\u0644\u0625\u0646\u062a\u0627\u062c\u064a\u0629', 'Productivity'],
  [
    '\u0627\u0644\u0645\u0648\u0627\u0631\u062f \u0627\u0644\u0628\u0634\u0631\u064a\u0629',
    'People',
  ],
  ['\u0627\u0644\u062a\u0648\u0627\u0635\u0644', 'Communication'],
  ['\u0627\u0644\u0623\u062f\u0648\u0627\u062a', 'Tools'],
];

function renameCategories(db) {
  const rename = db.prepare('UPDATE apps SET category=? WHERE category=?');
  for (const [from, to] of OLD_CATEGORIES) rename.run(to, from);
  db.exec(
    `UPDATE apps SET category='Tools'
      WHERE category NOT IN ('Productivity','People','Communication','Tools')`,
  );
}

/* Every app that has a file but no version gets one, which becomes its latest. */
function versionExistingApps(db) {
  // Icons of the first release were always uploaded by hand, so they are custom icons.
  db.exec(`UPDATE apps SET custom_icon=1 WHERE icon_file IS NOT NULL AND latest_version_id IS NULL
    AND NOT EXISTS (SELECT 1 FROM app_versions WHERE app_id=apps.id)`);
  const rows = db
    .prepare(
      `SELECT * FROM apps WHERE file IS NOT NULL AND removed_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM app_versions WHERE app_id=apps.id)`,
    )
    .all();
  const insert = db.prepare(
    `INSERT INTO app_versions(id,app_id,version,build,size,min_ios,extensions,file,icon_file,
      notes,published,source,source_host,created_by,created_at)
     VALUES(?,?,?,NULL,?,?,?,?,NULL,'',1,'legacy',NULL,NULL,?)`,
  );
  const point = db.prepare('UPDATE apps SET latest_version_id=? WHERE id=?');
  for (const app of rows) {
    const id = randomUUID();
    insert.run(
      id,
      app.id,
      app.version,
      app.size || null,
      app.min_ios,
      // The first release kept only a count; the names are read from the file later.
      app.extensions ? null : '[]',
      app.file,
      app.updated_at || app.created_at,
    );
    point.run(id, app.id);
  }
}

function linkInstallations(db) {
  db.exec(`UPDATE installations SET version_id=(
      SELECT v.id FROM app_versions v WHERE v.app_id=installations.app_id
        AND v.version=installations.version AND v.source='legacy')
    WHERE version_id IS NULL`);
}

function backfill(db) {
  db.exec(`UPDATE devices SET engine_profile='device-'||id WHERE engine_profile IS NULL;
    UPDATE jobs SET updated_at=created_at WHERE updated_at IS NULL;
    UPDATE jobs SET finished_at=updated_at WHERE finished_at IS NULL
      AND status IN ('succeeded','failed','needs_review','cancelled');`);
}

export function migrate(db) {
  db.exec(tables);
  addColumns(db);
  db.exec(indexes);
  removeDemoApps(db);
  renameCategories(db);
  versionExistingApps(db);
  linkInstallations(db);
  backfill(db);
  translateLegacy(db);
}
