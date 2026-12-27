/* The library, as an administrator manages it. New files arrive through imports. */
import { randomUUID } from 'node:crypto';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import multer from 'multer';
import sharp from 'sharp';
import { z } from 'zod';
import { requireAdmin } from '../http/guards.mjs';
import { CATEGORIES } from '../http/schemas.mjs';
import { HttpError } from '../lib/http-error.mjs';
import { say } from '../messages/index.mjs';

const changes = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  subtitle: z.string().trim().max(180).optional(),
  description: z.string().trim().max(4000).optional(),
  category: z.enum(CATEGORIES).optional(),
  published: z.boolean().optional(),
  featured: z.boolean().optional(),
  latest_version_id: z.uuid().optional(),
});
const versionChanges = z.object({
  notes: z.string().trim().max(4000).optional(),
  published: z.boolean().optional(),
});

async function renderIcon(source, output) {
  const format = async () => {
    try {
      return (await sharp(source, { limitInputPixels: 16 * 1024 ** 2 }).metadata()).format;
    } catch {
      throw new HttpError(400, 'bad_icon', say('error.iconRead'));
    }
  };
  if (!['png', 'jpeg', 'webp'].includes(await format()))
    throw new HttpError(400, 'bad_icon', say('error.iconFormat'));
  try {
    await sharp(source, { limitInputPixels: 16 * 1024 ** 2, animated: false })
      .rotate()
      .resize(512, 512, { fit: 'contain', background: { r: 255, g: 255, b: 255, alpha: 0 } })
      .png()
      .toFile(output);
  } catch {
    throw new HttpError(400, 'bad_icon', say('error.iconRead'));
  }
}

export function mountApps(app, { config, catalog }) {
  const upload = multer({
    dest: config.paths.uploads,
    limits: { fileSize: 5 * 1024 ** 2, files: 1, fields: 2 },
  });
  const full = (id) => catalog.getApp(id, { includeHidden: true });

  app.get('/api/admin/apps', requireAdmin, (req, res) =>
    res.json({ apps: catalog.listApps({ includeHidden: true }) }),
  );

  app.patch('/api/admin/apps/:id', requireAdmin, (req, res) => {
    const body = changes.parse(req.body);
    res.json({ app: catalog.updateApp(req.params.id, body, req.user.id) });
  });

  app.delete('/api/admin/apps/:id', requireAdmin, (req, res) => {
    catalog.removeApp(req.params.id, req.user.id);
    res.json({ ok: true });
  });

  app.patch('/api/admin/apps/:id/versions/:version_id', requireAdmin, (req, res) => {
    const body = versionChanges.parse(req.body);
    const { id, version_id } = req.params;
    res.json({ app: catalog.updateVersion(id, version_id, body, req.user.id) });
  });

  app.delete('/api/admin/apps/:id/versions/:version_id', requireAdmin, (req, res) => {
    const { id, version_id } = req.params;
    res.json({ app: catalog.removeVersion(id, version_id, req.user.id) });
  });

  app.put('/api/admin/apps/:id/icon', requireAdmin, upload.single('icon'), async (req, res) => {
    const output = join(config.paths.icons, `${randomUUID()}.png`);
    let kept = false;
    try {
      catalog.requireApp(req.params.id);
      if (!req.file) throw new HttpError(400, 'bad_icon', say('error.iconRead'));
      await renderIcon(req.file.path, output);
      catalog.setIcon(req.params.id, output, req.user.id);
      kept = true;
      res.json({ app: full(req.params.id) });
    } finally {
      if (req.file) rmSync(req.file.path, { force: true });
      if (!kept) rmSync(output, { force: true });
    }
  });

  app.delete('/api/admin/apps/:id/icon', requireAdmin, (req, res) => {
    res.json({ app: catalog.setIcon(req.params.id, null, req.user.id) });
  });
}
