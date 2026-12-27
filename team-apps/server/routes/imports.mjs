import express from 'express';
import { z } from 'zod';
import { HttpError } from '../lib/http-error.mjs';
import { MAX_CHUNK } from '../ipa/upload.mjs';

const fromLink = z.strictObject({
  url: z.string().trim().min(1).max(4096),
  auto_publish: z.boolean().optional(),
});
const fromFile = z.strictObject({
  file_name: z.string().min(1).max(400),
  size: z.number().int().positive(),
  auto_publish: z.boolean().optional(),
});
const publication = z.strictObject({
  app_id: z.uuid().optional(),
  name: z.string().trim().min(1).max(120).optional(),
  subtitle: z.string().trim().max(180).optional(),
  description: z.string().trim().max(4000).optional(),
  category: z.enum(['Productivity', 'People', 'Communication', 'Tools']).optional(),
  notes: z.string().trim().max(4000).optional(),
  published: z.boolean().optional(),
  featured: z.boolean().optional(),
  make_latest: z.boolean().optional(),
});
const chunkOffset = z
  .string()
  .regex(/^\d{1,12}$/)
  .transform(Number);

function parse(schema, value, message) {
  const result = schema.safeParse(value);
  if (!result.success) throw new HttpError(400, 'invalid_input', message);
  return result.data;
}

export function mountImports(app, { imports, requireAdmin }) {
  const json = express.json({ limit: '64kb' });

  app.post('/api/admin/imports', requireAdmin, json, async (req, res) => {
    const isLink = req.body?.url !== undefined;
    const body = parse(
      isLink ? fromLink : fromFile,
      req.body,
      'Send either a download link, or a file name and its size.',
    );
    const userId = req.user.id;
    const autoPublish = body.auto_publish ?? false;
    const created = isLink
      ? imports.createFromLink({ userId, url: body.url, autoPublish })
      : imports.createFromFile({ userId, fileName: body.file_name, size: body.size, autoPublish });
    res.status(201).json({ import: await created });
  });

  app.get('/api/admin/imports', requireAdmin, (req, res) => {
    res.json({ imports: imports.list() });
  });

  app.get('/api/admin/imports/:id', requireAdmin, (req, res) => {
    res.json({ import: imports.get(req.params.id) });
  });

  app.put('/api/admin/imports/:id/chunks', requireAdmin, async (req, res) => {
    try {
      const offset = parse(chunkOffset, req.query.offset, 'The position of this part is missing.');
      if (!req.is('application/octet-stream'))
        throw new HttpError(400, 'invalid_input', 'Send the file part as raw bytes.');
      if (Number(req.headers['content-length']) > MAX_CHUNK)
        throw new HttpError(413, 'chunk_too_large', 'One part of an upload can be 8 MB at most.');
      res.json({ import: await imports.writeChunk(req.params.id, offset, req) });
    } finally {
      // Whatever was not read must still be taken off the connection.
      req.resume();
    }
  });

  app.get('/api/admin/imports/:id/icon', requireAdmin, (req, res, next) => {
    res.set('Cache-Control', 'private, max-age=3600');
    res.type('png').sendFile(imports.iconPath(req.params.id), { dotfiles: 'allow' }, (error) => {
      if (error) next(error);
    });
  });

  app.delete('/api/admin/imports/:id', requireAdmin, async (req, res) => {
    await imports.remove(req.params.id);
    res.json({ ok: true });
  });

  app.post('/api/admin/imports/:id/publish', requireAdmin, json, async (req, res) => {
    const body = parse(publication, req.body ?? {}, 'Some of the app details are not valid.');
    res.status(201).json(await imports.publish(req.params.id, body, req.user.id));
  });
}
