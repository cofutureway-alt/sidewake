// Imports bring IPA files into the library, from a download link or from a chunked upload.
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, rmSync, statSync, truncateSync, writeFileSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { HttpError } from '../lib/http-error.mjs';
import { downloadTo } from '../ipa/download.mjs';
import { fileNameFrom, sanitizeFileName } from '../ipa/file-name.mjs';
import { normalizeLink } from '../ipa/links.mjs';
import { readIpa } from '../ipa/read-ipa.mjs';
import { ChunkError, storeChunk } from '../ipa/upload.mjs';

const MAX_SIZE = 1024 ** 3;
const MAX_DOWNLOADS = 2;
const DAY = 24 * 60 * 60_000;
const PERSIST_MS = 1000;

const now = () => new Date().toISOString();
const missing = () => new HttpError(404, 'not_found', 'This import no longer exists.');

export function createImports({ db, paths, catalog, config = {}, event }) {
  mkdirSync(paths.imports, { recursive: true, mode: 0o700 });

  const live = new Map(); // id -> { bytes, total, speed, fileName, persistedAt }
  const downloads = new Map(); // id -> { controller, done }
  const reads = new Map(); // id -> promise
  const chunkLocks = new Map(); // id -> promise
  const publishing = new Set();
  const removing = new Set();
  const queue = [];
  let publishTail = Promise.resolve();
  let stopped = false;

  const fileOf = (id) => join(paths.imports, `${id}.ipa`);
  const iconOf = (id) => join(paths.imports, `${id}.png`);
  const rowOf = (id) => db.prepare('SELECT * FROM imports WHERE id=?').get(id);
  const allowPrivate = Boolean(config.allowPrivateLinks);

  function requireRow(id) {
    const row = rowOf(id);
    if (!row) throw missing();
    return row;
  }

  // Column names come from this file only, never from a request.
  function update(id, values) {
    const entries = Object.entries({ ...values, updated_at: now() });
    db.prepare(`UPDATE imports SET ${entries.map(([key]) => `${key}=?`).join(',')} WHERE id=?`).run(
      ...entries.map(([, value]) => value),
      id,
    );
  }

  function removeFiles(id) {
    for (const path of [fileOf(id), `${fileOf(id)}.part`, iconOf(id)])
      rmSync(path, { force: true });
  }

  function drop(id) {
    live.delete(id);
    removeFiles(id);
    db.prepare('DELETE FROM imports WHERE id=?').run(id);
  }

  function insert({ userId, source, url, host, fileName, total, autoPublish }) {
    const id = randomUUID();
    const created = now();
    db.prepare(
      `INSERT INTO imports(id,user_id,source,url,source_host,file_name,phase,bytes,total,error,
        auto_publish,metadata,icon_file,file,created_at,updated_at)
       VALUES(?,?,?,?,?,?,'receiving',0,?,NULL,?,NULL,NULL,?,?,?)`,
    ).run(
      id,
      userId,
      source,
      url,
      host,
      fileName,
      total,
      autoPublish ? 1 : 0,
      fileOf(id),
      created,
      created,
    );
    return id;
  }

  function matchFor(metadata) {
    const found = metadata && catalog.findByBundle(metadata.bundle);
    if (!found) return null;
    const app = catalog.getApp(found.id, { includeHidden: true }) ?? found;
    const versions = app.versions ?? [];
    return {
      app_id: app.id,
      name: app.name,
      latest_version: app.latest?.version ?? versions[0]?.version ?? null,
      same_version: versions.some(
        (item) => item.version === metadata.version && (item.build ?? null) === metadata.build,
      ),
    };
  }

  function publicImport(row) {
    const current = live.get(row.id);
    const metadata = row.metadata ? JSON.parse(row.metadata) : null;
    if (metadata)
      metadata.icon_url = row.icon_file
        ? `/api/admin/imports/${row.id}/icon?v=${encodeURIComponent(row.created_at)}`
        : null;
    return {
      id: row.id,
      source: row.source,
      file_name: current?.fileName ?? row.file_name,
      phase: row.phase,
      bytes: current?.bytes ?? row.bytes,
      total: current?.total ?? row.total,
      bytes_per_second: row.phase === 'receiving' ? (current?.speed ?? null) : null,
      error: row.error,
      auto_publish: Boolean(row.auto_publish),
      metadata: row.phase === 'ready' ? metadata : null,
      match: row.phase === 'ready' ? matchFor(metadata) : null,
      created_at: row.created_at,
    };
  }

  const get = (id) => publicImport(requireRow(id));
  const list = () =>
    db.prepare('SELECT * FROM imports ORDER BY created_at DESC, id').all().map(publicImport);
  const active = () =>
    db
      .prepare(
        `SELECT * FROM imports WHERE phase IN ('receiving','reading') OR updated_at >= ?
         ORDER BY created_at DESC, id`,
      )
      .all(new Date(Date.now() - 60_000).toISOString())
      .map(publicImport);

  const counted = ({ bytes, total }) => (total === undefined ? { bytes } : { bytes, total });

  // Byte counts change many times a second; the table hears about them at most once a second.
  function progress(id, values) {
    const current = { ...live.get(id), ...values };
    live.set(id, current);
    if (current.persistedAt && Date.now() - current.persistedAt < PERSIST_MS) return;
    current.persistedAt = Date.now();
    update(id, {
      ...counted(current),
      ...(current.fileName ? { file_name: current.fileName } : {}),
    });
  }

  function failImport(id, message) {
    live.delete(id);
    removeFiles(id);
    if (rowOf(id)) update(id, { phase: 'failed', error: message, url: null, icon_file: null });
  }

  function beginRead(id) {
    const task = read(id)
      .catch((error) => console.error('Import could not be finished:', error))
      .finally(() => reads.delete(id));
    reads.set(id, task);
  }

  async function read(id) {
    try {
      const { icon, minIos, ...found } = await readIpa(fileOf(id));
      const metadata = {
        name: found.name,
        bundle: found.bundle,
        version: found.version,
        build: found.build,
        min_ios: minIos,
        extensions: found.extensions,
        size: statSync(fileOf(id)).size,
        developer: found.developer,
        category: found.category || 'Tools',
      };
      if (icon) await writeFile(iconOf(id), icon, { mode: 0o600 });
      if (!rowOf(id)) return removeFiles(id);
      update(id, {
        phase: 'ready',
        metadata: JSON.stringify(metadata),
        icon_file: icon ? iconOf(id) : null,
        error: null,
      });
    } catch (error) {
      // readIpa() words its own errors for the user; system errors carry a code.
      const message = error.code
        ? 'The file could not be read. Try the import again.'
        : error.message;
      return failImport(id, message);
    }
    const row = rowOf(id);
    // A cancelled import must not reach the library while its removal waits for this read.
    if (!row?.auto_publish || removing.has(id)) return;
    try {
      await enqueuePublish(id, {}, row.user_id, { automatic: true });
    } catch (error) {
      if (rowOf(id))
        update(id, {
          error:
            error instanceof HttpError
              ? error.message
              : 'The app could not be published automatically. Publish it yourself.',
        });
    }
  }

  function pump() {
    while (!stopped && downloads.size < MAX_DOWNLOADS && queue.length) {
      const id = queue.shift();
      const controller = new AbortController();
      const entry = { controller };
      downloads.set(id, entry);
      entry.done = download(id, controller.signal)
        .catch((error) => console.error('Import download could not be handled:', error))
        .finally(() => {
          downloads.delete(id);
          pump();
        });
    }
  }

  async function download(id, signal) {
    const row = rowOf(id);
    if (!row?.url) return;
    try {
      const result = await downloadTo(row.url, fileOf(id), {
        ...config.download,
        signal,
        allowPrivate,
        onProgress: ({ bytes, total, bytesPerSecond, fileName }) =>
          progress(id, { bytes, total, speed: bytesPerSecond, fileName }),
      });
      live.delete(id);
      update(id, {
        phase: 'reading',
        url: null,
        bytes: result.bytes,
        total: result.bytes,
        file_name: result.fileName,
      });
    } catch (error) {
      // Shutting down keeps the link so that the download starts again next time.
      if (stopped) return;
      if (!signal.aborted) failImport(id, error.message);
      return;
    }
    beginRead(id);
  }

  function enqueue(id) {
    queue.push(id);
    pump();
  }

  function createFromLink({ userId, url, autoPublish = false }) {
    let link;
    try {
      link = normalizeLink(url);
    } catch (error) {
      throw new HttpError(400, 'invalid_link', error.message);
    }
    const id = insert({
      userId,
      source: 'link',
      url: link,
      host: new URL(url.trim()).hostname,
      fileName: fileNameFrom(undefined, url.trim()),
      total: null,
      autoPublish,
    });
    enqueue(id);
    return get(id);
  }

  function createFromFile({ userId, fileName, size, autoPublish = false }) {
    const name = sanitizeFileName(fileName);
    if (!name.toLowerCase().endsWith('.ipa'))
      throw new HttpError(400, 'not_an_ipa', 'Choose a file that ends in .ipa.');
    if (!Number.isInteger(size) || size < 1)
      throw new HttpError(400, 'empty_file', 'That file is empty. Choose another file.');
    if (size > MAX_SIZE)
      throw new HttpError(413, 'file_too_large', 'That file is larger than 1 GB.');
    const id = insert({
      userId,
      source: 'file',
      url: null,
      host: null,
      fileName: name,
      total: size,
      autoPublish,
    });
    writeFileSync(fileOf(id), '', { mode: 0o600 });
    return get(id);
  }

  async function receive(id, offset, readable) {
    const row = requireRow(id);
    if (row.source !== 'file' || row.phase === 'failed')
      throw new HttpError(409, 'not_receiving', 'This import does not accept an upload.');
    const stored = live.get(id)?.bytes ?? row.bytes;
    if (row.phase !== 'receiving' && offset >= stored)
      throw new HttpError(409, 'not_receiving', 'This file is already complete.');
    let bytes;
    try {
      bytes = await storeChunk({ path: fileOf(id), offset, stored, size: row.total, readable });
    } catch (error) {
      if (error instanceof ChunkError) throw new HttpError(error.status, error.code, error.message);
      throw error;
    }
    if (bytes === stored || !rowOf(id)) return get(id);
    if (bytes < row.total) progress(id, { bytes });
    else {
      live.delete(id);
      update(id, { phase: 'reading', bytes });
      beginRead(id);
    }
    return get(id);
  }

  // Chunks of one import are written one after the other.
  function writeChunk(id, offset, readable) {
    const task = (chunkLocks.get(id) ?? Promise.resolve()).then(() =>
      receive(id, offset, readable),
    );
    const settled = task
      .catch(() => {})
      .finally(() => {
        if (chunkLocks.get(id) === settled) chunkLocks.delete(id);
      });
    chunkLocks.set(id, settled);
    return task;
  }

  async function remove(id) {
    requireRow(id);
    if (publishing.has(id))
      throw new HttpError(409, 'publishing', 'This app is being published. Wait a moment.');
    removing.add(id);
    try {
      const queued = queue.indexOf(id);
      if (queued >= 0) queue.splice(queued, 1);
      downloads.get(id)?.controller.abort(new Error('The import was removed.'));
      // A download that ends right now starts a read, so wait for the download first.
      await downloads.get(id)?.done;
      await Promise.all([chunkLocks.get(id), reads.get(id)]);
      drop(id);
    } finally {
      removing.delete(id);
    }
  }

  // `automatic` adds to the app with the same bundle id when the library already has it.
  async function addToLibrary(id, body, userId, { automatic }) {
    const row = requireRow(id);
    if (row.phase !== 'ready')
      throw new HttpError(409, 'not_ready', 'This file is not ready yet. Wait until it is read.');
    const metadata = JSON.parse(row.metadata);
    const found = catalog.findByBundle(metadata.bundle);
    const targetId = body.app_id ?? (automatic ? found?.id : undefined);
    const files = {
      userId,
      metadata,
      ipaPath: fileOf(id),
      iconPath: row.icon_file,
      source: row.source,
      sourceHost: row.source_host,
      notes: body.notes ?? '',
    };
    let result;
    let title;
    let name;
    if (targetId) {
      const target = catalog.getApp(targetId, { includeHidden: true });
      if (!target)
        throw new HttpError(404, 'app_not_found', 'That app is no longer in the library.');
      if (target.bundle !== metadata.bundle)
        throw new HttpError(
          409,
          'bundle_mismatch',
          `This file is ${metadata.bundle}, but ${target.name} is ${target.bundle}. ` +
            'Publish it as a new app instead.',
        );
      result = await catalog.addVersion({
        ...files,
        appId: targetId,
        published: body.published ?? true,
        makeLatest: body.make_latest ?? true,
      });
      title = 'A new version was added to the library';
      name = target.name;
    } else {
      if (found)
        throw new HttpError(
          409,
          'bundle_exists',
          `The library already has an app with the bundle id ${metadata.bundle}. ` +
            'Add this file as a new version of it.',
        );
      name = body.name ?? metadata.name;
      result = await catalog.createApp({
        ...files,
        fields: {
          name,
          subtitle: body.subtitle ?? '',
          description: body.description ?? '',
          category: body.category ?? metadata.category,
          published: body.published ?? true,
          featured: body.featured ?? false,
        },
      });
      title = 'An app was added to the library';
    }
    drop(id);
    event?.(userId, title, `${name} ${metadata.version}`);
    return result;
  }

  // One publish at a time, so two files of the same new app cannot both create it.
  function enqueuePublish(id, body, userId, options) {
    if (publishing.has(id))
      return Promise.reject(
        new HttpError(409, 'publishing', 'This app is already being published.'),
      );
    publishing.add(id);
    const task = publishTail.then(async () => {
      const { appId, versionId } = await addToLibrary(id, body, userId, options);
      return { app: catalog.getApp(appId, { includeHidden: true }), version_id: versionId };
    });
    publishTail = task.catch(() => {}).finally(() => publishing.delete(id));
    return task;
  }

  const publish = (id, body = {}, userId) => enqueuePublish(id, body, userId, { automatic: false });

  function iconPath(id) {
    const row = requireRow(id);
    if (!row.icon_file || !existsSync(row.icon_file))
      throw new HttpError(404, 'no_icon', 'This app has no icon that could be read.');
    return row.icon_file;
  }

  function recover(row) {
    const age = Date.now() - Date.parse(row.updated_at);
    if (row.phase === 'ready' || row.phase === 'failed') {
      if (age > 7 * DAY) drop(row.id);
    } else if (row.phase === 'reading') {
      beginRead(row.id);
    } else if (row.source === 'link') {
      removeFiles(row.id);
      if (!row.url) return failImport(row.id, 'The download was interrupted. Start it again.');
      update(row.id, { bytes: 0, total: null });
      queue.push(row.id);
    } else if (age > DAY || !existsSync(fileOf(row.id))) {
      drop(row.id);
    } else {
      const bytes = Math.min(statSync(fileOf(row.id)).size, row.total);
      truncateSync(fileOf(row.id), bytes);
      if (bytes < row.total) db.prepare('UPDATE imports SET bytes=? WHERE id=?').run(bytes, row.id);
      else {
        update(row.id, { phase: 'reading', bytes });
        beginRead(row.id);
      }
    }
  }

  function start() {
    stopped = false;
    for (const row of db.prepare('SELECT * FROM imports ORDER BY created_at, id').all())
      recover(row);
    pump();
  }

  async function stop() {
    stopped = true;
    queue.length = 0;
    for (const { controller } of downloads.values()) controller.abort(new Error('Shutting down.'));
    await Promise.all([...downloads.values()].map((entry) => entry.done));
    await Promise.all([...chunkLocks.values()]);
    await Promise.all([...reads.values()]);
    await publishTail;
    for (const [id, current] of live) if (rowOf(id)) update(id, counted(current));
  }

  return {
    start,
    stop,
    createFromLink,
    createFromFile,
    writeChunk,
    get,
    list,
    active,
    remove,
    publish,
    iconPath,
  };
}
