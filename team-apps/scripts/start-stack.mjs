import 'dotenv/config';
import { spawn } from 'node:child_process';
import { mkdirSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { requireEngine } from '../server/config/engine-path.mjs';
import { ENGINE_USER, readEnv } from '../server/config/legacy.mjs';
import { isLoopback, openPort } from '../server/config/network.mjs';
const dev = process.argv.includes('--dev');
// --lan opens the portal to the local network. The engine stays on this computer.
if (process.argv.includes('--lan') && isLoopback(readEnv('LISTEN_HOST', '127.0.0.1'))) {
  if (process.env.NODE_ENV === 'production')
    throw new Error('--lan is plain HTTP: remove NODE_ENV=production or put HTTPS in front.');
  process.env.SIDEWAKE_LISTEN_HOST = '0.0.0.0';
}
const binary = requireEngine();
if (!process.env.ALTKEEPER_PIN || !process.env.ALTKEEPER_VAULT_KEY || !readEnv('MASTER_KEY'))
  throw new Error('Run npm run init:local first.');
if (!dev && !existsSync(resolve('dist/index.html'))) throw new Error('Run npm run build first.');
const url = new URL(process.env.ALTKEEPER_URL || 'http://127.0.0.1:8787');
if (url.hostname !== '127.0.0.1' || url.protocol !== 'http:')
  throw new Error('Local launcher requires a loopback engine URL.');
const portalPort = Number(process.env.PORT || 4311);
if (!(await openPort(portalPort, readEnv('LISTEN_HOST', '127.0.0.1')))) {
  console.error(
    `Port ${portalPort} is used by another program, or Sidewake is already running. ` +
      'Close it, or set another PORT in team-apps/.env.',
  );
  process.exit(1);
}
// Only the portal talks to the engine, so any free port will do when the usual one is taken.
url.port = (await openPort(Number(url.port || 8787))) ?? (await openPort(0));
process.env.ALTKEEPER_URL = url.origin;
const dir = resolve(readEnv('ENGINE_DATA_DIR', '.data/engine'));
mkdirSync(dir, { recursive: true, mode: 0o700 });
const children = [];
let closing = false;
function child(command, args, options = {}) {
  const instance = spawn(command, args, { stdio: 'inherit', windowsHide: true, ...options });
  children.push(instance);
  instance.once('error', () => {
    console.error('A service could not start.');
    stop(1);
  });
  instance.once('exit', (code) => {
    if (!closing) stop(code || 0);
  });
  return instance;
}
function stop(code = 0) {
  if (closing) return;
  closing = true;
  for (const service of children) service.kill();
  setTimeout(() => process.exit(code), 1500).unref();
}
process.on('SIGINT', () => stop());
process.on('SIGTERM', () => stop());
process.on('message', (message) => {
  if (message?.type === 'shutdown') stop();
});
// USB pairing belongs to the Windows app, never to the server. Bonjour stays on: without a VPN
// it is how the engine finds phones.
child(binary, ['serve', '--bind', `127.0.0.1:${url.port}`, '--dir', dir], {
  env: {
    ...process.env,
    ALTKEEPER_WEB_PIN: process.env.ALTKEEPER_PIN,
    ALTKEEPER_LANG: 'en',
    ALTKEEPER_NO_AUTO_PAIR: '1',
    ALTKEEPER_NO_USB: '1',
    ALTKEEPER_NO_LOCAL_ANISETTE: '1',
  },
});
let healthy = false;
for (let attempt = 0; attempt < 60 && !closing; attempt++) {
  try {
    const response = await fetch(`${url.origin}/api/team/health`, {
      headers: {
        Authorization: `Basic ${Buffer.from(`${ENGINE_USER}:${process.env.ALTKEEPER_PIN}`).toString('base64')}`,
      },
      signal: AbortSignal.timeout(1000),
    });
    const state = response.ok ? await response.json() : null;
    if (state?.contract_version === 2 && state.vault_configured) {
      healthy = true;
      break;
    }
  } catch {
    /* process startup */
  }
  await new Promise((accept) => setTimeout(accept, 1000));
}
if (!healthy) {
  console.error('Engine API v2 with encryption did not become ready.');
  stop(1);
} else {
  child(process.execPath, [...(dev ? ['--watch'] : []), 'server/index.mjs']);
  if (dev) child(process.execPath, ['node_modules/vite/bin/vite.js', '--host', '127.0.0.1']);
  const host = readEnv('LISTEN_HOST', '127.0.0.1');
  const open = isLoopback(host) || host === '0.0.0.0' || host === '::' ? '127.0.0.1' : host;
  console.log(`Sidewake: http://${open}:${dev ? 5173 : process.env.PORT || 4311}`);
}
