// `npm run demo`: the real portal with a pretend signing engine, pretend phones and sample data.
// No iPhone is needed. Everything lives in a temporary folder that is removed on exit, the server
// listens on this computer only, and neither .env nor .data is read.
//   npm run demo -- [--port 4311] [--mode wifi|vpn] [--fail]
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { createApp } from '../server/app.mjs';
import { loadConfig } from '../server/config/config.mjs';
import { openDatabase } from '../server/db/database.mjs';
import { wireGuardKeys } from '../server/lib/wireguard.mjs';
import { createServices } from '../server/services/index.mjs';
import { startDemoEngine } from './demo/engine.mjs';
import { startDemoLinks } from './demo/links.mjs';
import { createDemoPhones } from './demo/phones.mjs';
import { ACCOUNTS, seed } from './demo/seed.mjs';

const root = resolve(fileURLToPath(import.meta.url), '..', '..');

export async function startDemo({ port = 4311, mode = 'vpn', fail = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'sidewake-demo-'));
  const closers = [() => rmSync(dir, { recursive: true, force: true, maxRetries: 5 })];
  const stop = async () => {
    while (closers.length) await closers.pop()();
  };
  try {
    let db;
    const phones = createDemoPhones();
    const engine = await startDemoEngine({ db: () => db, reachable: phones.reachable, fail });
    closers.push(engine.close);
    // Only these values are read: the real environment and .env stay out of the demo.
    const config = loadConfig(
      {
        PORT: String(port),
        SIDEWAKE_DATA_DIR: dir,
        SIDEWAKE_NETWORK: mode,
        SIDEWAKE_WG_PUBLIC_KEY: wireGuardKeys().publicKey,
        SIDEWAKE_WG_ENDPOINT: 'vpn.example.invalid:51820',
        SIDEWAKE_ALLOW_PRIVATE_LINKS: '1', // the sample links are on this computer
        ALTKEEPER_URL: engine.url,
        ALTKEEPER_PIN: 'demo-pin',
      },
      { cwd: root },
    );
    db = openDatabase(config.paths.root);
    closers.push(() => db.close());
    const services = createServices({ config, db, interval: 500 });
    await services.imports.start();
    closers.push(() => services.imports.stop());

    phones.start({ db, config, services, ...(await seed({ db, config, services })) });
    closers.push(phones.stop);
    services.worker.start();
    closers.push(() => services.worker.stop());
    const links = await startDemoLinks();
    closers.push(links.close);

    const server = createApp({ config, db, services }).listen(port, '127.0.0.1');
    await new Promise((done, reject) => server.once('listening', done).once('error', reject));
    closers.push(() => {
      server.closeAllConnections();
      server.close();
    });
    const url = `http://127.0.0.1:${server.address().port}`;
    return { url, dir, links: links.urls, failNext: engine.failNext, stop };
  } catch (error) {
    await stop();
    throw error;
  }
}

async function main() {
  const { values } = parseArgs({
    options: {
      port: { type: 'string', default: '4311' },
      mode: { type: 'string', default: 'vpn' },
      fail: { type: 'boolean', default: false },
    },
  });
  const demo = await startDemo({ ...values, port: Number(values.port) });
  console.log(`
Sidewake demo  ${demo.url}   (network mode: ${values.mode})

  Administrator  ${ACCOUNTS.admin.email}
  Member         ${ACCOUNTS.member.email}
  Password       ${ACCOUNTS.password}

  Apple sign-in code: any six digits except 000000.
  Links to paste under "Add an app" (each takes about 10 seconds):
    new app      ${demo.links.fresh}
    new version  ${demo.links.update}
${values.fail ? '\n  --fail: the next install will fail.\n' : ''}
Press Ctrl+C to stop. The sample data is removed.`);
  let closing = false;
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK'])
    process.on(signal, () => {
      if (closing) return;
      closing = true;
      demo.stop().finally(() => process.exit(0));
    });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  main().catch((error) => {
    console.error(error.code === 'EADDRINUSE' ? 'That port is busy. Try --port 4312.' : error);
    process.exit(1);
  });
