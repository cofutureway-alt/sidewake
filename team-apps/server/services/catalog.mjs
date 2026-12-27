/* The app library: apps, their versions and the files behind them. */
import { randomUUID } from 'node:crypto';
import { copyFileSync, existsSync, renameSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import * as serialize from '../http/serializers.mjs';
import { transaction } from '../db/database.mjs';
import { HttpError } from '../lib/http-error.mjs';
import { isoNow } from '../lib/util.mjs';
import { say } from '../messages/index.mjs';
import { ACTIVE, activeSQL } from '../jobs/queue.mjs';

const notFound = () => new HttpError(404, 'app_not_found', say('error.appNotFound'));

// Rename, or copy and remove when the source is on another drive.
function move(from, to) {
  try {
    renameSync(from, to);
  } catch (error) {
    if (error.code !== 'EXDEV') throw error;
    copyFileSync(from, to);
    rmSync(from, { force: true });
  }
}

/* The version offered as latest: the chosen one, or the newest published one when that is hidden.
   `rows` are newest first. */
export function effectiveLatest(app, rows) {
  const chosen = rows.find((row) => row.id === app.latest_version_id);
  if (chosen?.published) return chosen;
  return rows.find((row) => row.published) ?? null;
}

export function createCatalog({ db, paths, event = () => {} }) {
  const appRow = (id) => db.prepare('SELECT * FROM apps WHERE id=? AND removed_at IS NULL').get(id);
  const versionRows = (appId) =>
    db
      .prepare('SELECT * FROM app_versions WHERE app_id=? ORDER BY created_at DESC, rowid DESC')
      .all(appId);

  function requireApp(id) {
    const row = appRow(id);
    if (!row) throw notFound();
    return row;
  }

  function requireVersion(appId, versionId) {
    const row = db
      .prepare('SELECT * FROM app_versions WHERE id=? AND app_id=?')
      .get(versionId, appId);
    if (!row) throw new HttpError(404, 'version_not_found', say('error.versionNotFound'));
    return row;
  }

  const findByBundle = (bundle) =>
    db
      .prepare(
        `SELECT * FROM apps WHERE bundle=? AND removed_at IS NULL
          ORDER BY latest_version_id IS NULL, created_at LIMIT 1`,
      )
      .get(bundle) ?? null;

  function view(row, includeHidden) {
    const rows = versionRows(row.id);
    const visible = includeHidden ? rows : rows.filter((item) => item.published);
    return serialize.app(row, visible, effectiveLatest(row, rows));
  }

  function getApp(appId, { includeHidden = false } = {}) {
    const row = appRow(appId);
    if (!row || (!includeHidden && !row.published)) return null;
    return view(row, includeHidden);
  }

  /* Administrators see every app; `publishedOnly` is the library people browse. */
  function listApps({ includeHidden = false, publishedOnly = false } = {}) {
    return db
      .prepare(
        `SELECT * FROM apps WHERE removed_at IS NULL ${
          publishedOnly ? 'AND published=1 AND latest_version_id IS NOT NULL' : ''
        } ORDER BY featured DESC, created_at DESC, id`,
      )
      .all()
      .map((row) => view(row, includeHidden));
  }

  // Moves the import's files into the library; `undo` puts them back.
  function adopt(ipaPath, iconPath) {
    const file = join(paths.ipas, `${randomUUID()}.ipa`);
    const icon = iconPath && existsSync(iconPath) ? join(paths.icons, `${randomUUID()}.png`) : null;
    move(ipaPath, file);
    if (icon) move(iconPath, icon);
    return {
      file,
      icon,
      undo() {
        move(file, ipaPath);
        if (icon) move(icon, iconPath);
      },
    };
  }

  function insertVersion(appId, input, files) {
    const { metadata, userId, source, sourceHost, notes = '', published = true } = input;
    const id = randomUUID();
    db.prepare(
      `INSERT INTO app_versions(id,app_id,version,build,size,min_ios,extensions,file,icon_file,
        notes,published,source,source_host,created_by,created_at)
       VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    ).run(
      id,
      appId,
      metadata.version,
      metadata.build ?? null,
      metadata.size ?? statSync(files.file).size,
      metadata.min_ios ?? null,
      JSON.stringify(metadata.extensions ?? []),
      files.file,
      files.icon,
      notes ?? '',
      Number(published),
      source ?? 'upload',
      sourceHost ?? null,
      userId ?? null,
      isoNow(),
    );
    return id;
  }

  /* The apps table mirrors the latest version, so older code and queries stay right. */
  function mirrorLatest(appId) {
    const row = requireApp(appId);
    const latest = effectiveLatest(row, versionRows(appId));
    if (!latest) return;
    const extensions = serialize.version(latest).extensions;
    db.prepare(
      `UPDATE apps SET version=?,size=?,min_ios=?,file=?,sha256=NULL,extensions=?,icon_file=?,
        sample=0,updated_at=? WHERE id=?`,
    ).run(
      latest.version ?? '',
      latest.size ?? 0,
      latest.min_ios,
      latest.file,
      extensions.length,
      row.custom_icon ? row.icon_file : (latest.icon_file ?? row.icon_file),
      isoNow(),
      appId,
    );
  }

  function createApp(input) {
    const { fields, metadata } = input;
    if (findByBundle(metadata.bundle))
      throw new HttpError(409, 'bundle_exists', say('error.bundleExists'));
    const appId = randomUUID();
    const files = adopt(input.ipaPath, input.iconPath);
    try {
      return transaction(db, () => {
        const now = isoNow();
        db.prepare(
          `INSERT INTO apps(id,name,subtitle,description,category,version,bundle,color,glyph,
            featured,published,created_at,updated_at) VALUES(?,?,?,?,?,?,?,'#dce9d8','box',?,?,?,?)`,
        ).run(
          appId,
          fields.name || metadata.name,
          fields.subtitle ?? '',
          fields.description ?? '',
          fields.category ?? metadata.category ?? 'Tools',
          metadata.version,
          metadata.bundle,
          Number(!!fields.featured),
          Number(fields.published ?? true),
          now,
          now,
        );
        const versionId = insertVersion(appId, { ...input, published: true }, files);
        db.prepare('UPDATE apps SET latest_version_id=? WHERE id=?').run(versionId, appId);
        mirrorLatest(appId);
        return { appId, versionId };
      });
    } catch (error) {
      files.undo();
      throw error;
    }
  }

  function addVersion(input) {
    const { appId, metadata, makeLatest = true, published = true } = input;
    const row = requireApp(appId);
    if (row.bundle !== metadata.bundle)
      throw new HttpError(409, 'bundle_mismatch', say('error.bundleMismatch', { app: row.name }));
    const files = adopt(input.ipaPath, input.iconPath);
    try {
      return transaction(db, () => {
        const versionId = insertVersion(appId, { ...input, published }, files);
        if (makeLatest || !row.latest_version_id)
          db.prepare('UPDATE apps SET latest_version_id=? WHERE id=?').run(versionId, appId);
        mirrorLatest(appId);
        return { appId, versionId };
      });
    } catch (error) {
      files.undo();
      throw error;
    }
  }

  const activeJob = (where, ...values) =>
    db
      .prepare(`SELECT 1 FROM jobs WHERE ${where} AND status IN (${activeSQL})`)
      .get(...values, ...ACTIVE);

  function updateApp(appId, changes, userId) {
    return transaction(db, () => {
      const row = requireApp(appId);
      if (changes.published && !versionRows(appId).length)
        throw new HttpError(409, 'no_file', say('error.publishNeedsFile', { app: row.name }));
      if (changes.latest_version_id !== undefined) {
        if (!requireVersion(appId, changes.latest_version_id).published)
          throw new HttpError(409, 'version_hidden', say('error.latestHidden'));
      }
      const next = { ...row, ...changes };
      db.prepare(
        `UPDATE apps SET name=?,subtitle=?,description=?,category=?,published=?,featured=?,
          latest_version_id=?,updated_at=? WHERE id=?`,
      ).run(
        next.name,
        next.subtitle,
        next.description,
        next.category,
        Number(!!next.published),
        Number(!!next.featured),
        next.latest_version_id,
        isoNow(),
        appId,
      );
      mirrorLatest(appId);
      event(userId, say('event.appUpdated'), next.name);
      return getApp(appId, { includeHidden: true });
    });
  }

  // A file is deleted only when nothing in the library points at it any more.
  function discard(files) {
    const used = db.prepare(
      `SELECT 1 FROM app_versions WHERE file=? OR icon_file=?
       UNION SELECT 1 FROM apps WHERE removed_at IS NULL AND (file=? OR icon_file=?)`,
    );
    for (const file of new Set(files.filter(Boolean)))
      if (!used.get(file, file, file, file)) rmSync(file, { force: true });
  }

  function removeApp(appId, userId) {
    const files = transaction(db, () => {
      const row = requireApp(appId);
      if (activeJob('app_id=?', appId))
        throw new HttpError(409, 'app_busy', say('error.appBusy', { app: row.name }));
      const rows = versionRows(appId);
      db.prepare('UPDATE app_versions SET file=NULL,icon_file=NULL WHERE app_id=?').run(appId);
      db.prepare(
        `UPDATE apps SET removed_at=?,published=0,file=NULL,icon_file=NULL,updated_at=? WHERE id=?`,
      ).run(isoNow(), isoNow(), appId);
      event(userId, say('event.appRemoved'), row.name);
      return [row.file, row.icon_file, ...rows.flatMap((item) => [item.file, item.icon_file])];
    });
    discard(files);
  }

  function updateVersion(appId, versionId, changes, userId) {
    return transaction(db, () => {
      const app = requireApp(appId);
      const row = requireVersion(appId, versionId);
      db.prepare('UPDATE app_versions SET notes=?,published=? WHERE id=?').run(
        changes.notes ?? row.notes,
        Number(changes.published ?? !!row.published),
        versionId,
      );
      mirrorLatest(appId);
      event(userId, say('event.versionUpdated'), app.name);
      return getApp(appId, { includeHidden: true });
    });
  }

  function removeVersion(appId, versionId, userId) {
    const { files, result } = transaction(db, () => {
      const app = requireApp(appId);
      const row = requireVersion(appId, versionId);
      const rows = versionRows(appId);
      if (rows.length === 1)
        throw new HttpError(409, 'only_version', say('error.onlyVersion', { app: app.name }));
      if (activeJob('app_id=? AND (version_id=? OR version_id IS NULL)', appId, versionId))
        throw new HttpError(409, 'version_busy', say('error.versionBusy', { app: app.name }));
      db.prepare('DELETE FROM app_versions WHERE id=?').run(versionId);
      db.prepare('UPDATE installations SET version_id=NULL WHERE version_id=?').run(versionId);
      if (app.latest_version_id === versionId) {
        const rest = rows.filter((item) => item.id !== versionId);
        const next = rest.find((item) => item.published) ?? rest[0];
        db.prepare('UPDATE apps SET latest_version_id=? WHERE id=?').run(next.id, appId);
      }
      // The icon of the removed version must not stay on the app.
      if (!app.custom_icon && app.icon_file === row.icon_file)
        db.prepare('UPDATE apps SET icon_file=NULL WHERE id=?').run(appId);
      mirrorLatest(appId);
      event(userId, say('event.versionRemoved'), app.name);
      return { files: [row.file, row.icon_file], result: getApp(appId, { includeHidden: true }) };
    });
    discard(files);
    return result;
  }

  /* `path` is a finished PNG; null goes back to the icon inside the latest IPA. */
  function setIcon(appId, path, userId) {
    const previous = requireApp(appId);
    transaction(db, () => {
      const latest = effectiveLatest(previous, versionRows(appId));
      db.prepare('UPDATE apps SET icon_file=?,custom_icon=?,updated_at=? WHERE id=?').run(
        path ?? latest?.icon_file ?? null,
        Number(!!path),
        isoNow(),
        appId,
      );
      event(userId, say('event.appUpdated'), previous.name);
    });
    discard([previous.icon_file]);
    return getApp(appId, { includeHidden: true });
  }

  return {
    findByBundle,
    getApp,
    listApps,
    requireApp,
    createApp,
    addVersion,
    updateApp,
    removeApp,
    updateVersion,
    removeVersion,
    setIcon,
  };
}
