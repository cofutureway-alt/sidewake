import { z } from 'zod';
import { requireUser } from '../http/guards.mjs';
import * as serialize from '../http/serializers.mjs';

export function mountState(app, { db, views, catalog, imports }) {
  const unread = db.prepare(
    'SELECT COUNT(*) AS n FROM notifications WHERE user_id=? AND read_at IS NULL',
  );

  app.get('/api/state', requireUser, (req, res) => {
    const { id } = req.user;
    res.json({
      user: serialize.user(req.user),
      service: views.service(),
      apps: catalog.listApps({ publishedOnly: true, includeHidden: req.user.role === 'admin' }),
      devices: views.devices(id),
      installations: views.installations(id),
      jobs: views.stateJobs(req.user),
      notifications: db
        .prepare('SELECT * FROM notifications WHERE user_id=? ORDER BY created_at DESC LIMIT 50')
        .all(id)
        .map(serialize.notification),
      unread: unread.get(id).n,
      settings: serialize.settings(
        db.prepare('SELECT data FROM settings WHERE user_id=?').get(id)?.data,
      ),
    });
  });

  // Polled every second: memory and indexed queries only, never the engine.
  app.get('/api/progress', requireUser, (req, res) =>
    res.json({
      jobs: views.progressJobs(req.user),
      imports: req.user.role === 'admin' ? imports.active() : [],
    }),
  );

  app.get('/api/apps/:id/icon', requireUser, (req, res, next) => {
    const row = db
      .prepare('SELECT icon_file,published FROM apps WHERE id=? AND removed_at IS NULL')
      .get(req.params.id);
    if (!row?.icon_file || (!row.published && req.user.role !== 'admin'))
      return res.status(404).end();
    // The URL carries a cache key, so the picture can be kept.
    res.set('Cache-Control', 'private, max-age=31536000, immutable');
    res.type('png').sendFile(row.icon_file, { dotfiles: 'allow', cacheControl: false }, (error) => {
      if (error) next(error);
    });
  });

  app.post('/api/notifications/read', requireUser, (req, res) => {
    const { ids } = z.object({ ids: z.array(z.uuid()).max(500).optional() }).parse(req.body ?? {});
    const now = new Date().toISOString();
    if (ids) {
      const mark = db.prepare(
        'UPDATE notifications SET read_at=? WHERE id=? AND user_id=? AND read_at IS NULL',
      );
      for (const id of ids) mark.run(now, id, req.user.id);
    } else
      db.prepare('UPDATE notifications SET read_at=? WHERE user_id=? AND read_at IS NULL').run(
        now,
        req.user.id,
      );
    res.json({ ok: true, unread: unread.get(req.user.id).n });
  });
}
