export function mountHealth(app, { db }) {
  // Says that the portal runs; it says nothing about phones.
  app.get('/api/health', (req, res) => {
    db.prepare('SELECT 1').get();
    res.json({ ok: true });
  });
}
