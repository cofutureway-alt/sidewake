import 'dotenv/config';
import { createApp } from './app.mjs';
import { loadConfig } from './config/config.mjs';
import { isLoopback, portalHosts } from './config/network.mjs';
import { openDatabase } from './db/database.mjs';
import { backfillVersions } from './services/backfill.mjs';
import { createServices } from './services/index.mjs';

const config = loadConfig();
const db = openDatabase(config.paths.root);
const services = createServices({ config, db });
const { worker, mail, imports } = services;
const app = createApp({ config, db, services });

const server = app.listen(config.port, config.listenHost, () => {
  const { port } = server.address();
  console.log(`Sidewake API http://${config.listenHost}:${port}`);
  if (config.production || isLoopback(config.listenHost)) return;
  for (const host of portalHosts(config.listenHost))
    if (!isLoopback(host)) console.log(`Open from another device: http://${host}:${port}`);
  if (!db.prepare('SELECT 1 FROM users LIMIT 1').get())
    console.log(`Setup token for the first administrator: ${config.setupToken}`);
});
if (!config.workerDisabled) worker.start();
mail.start();
await imports.start();
void backfillVersions({ db, paths: config.paths });

let closing = false;
function shutdown() {
  if (closing) return;
  closing = true;
  setTimeout(() => process.exit(1), 30000).unref();
  server.close(async () => {
    await Promise.allSettled([worker.stop(), mail.stop(), imports.stop()]);
    db.close();
    process.exit(0);
  });
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
