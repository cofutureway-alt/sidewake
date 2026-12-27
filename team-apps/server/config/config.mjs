import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { readEnv } from './legacy.mjs';
import { isLoopback } from './network.mjs';

const AWG_NAMES = ['Jc', 'Jmin', 'Jmax', 'S1', 'S2', 'H1', 'H2', 'H3', 'H4'];

function ensurePaths(root) {
  const paths = {
    root,
    ipas: join(root, 'ipas'),
    icons: join(root, 'icons'),
    imports: join(root, 'imports'),
    uploads: join(root, 'uploads'),
  };
  for (const dir of Object.values(paths)) mkdirSync(dir, { recursive: true, mode: 0o700 });
  return paths;
}

const CONNECTOR_RELEASE =
  'https://github.com/cofutureway-alt/sidewake/releases/latest/download/Sidewake-Connector.exe';

/* Where to send people when the exe is not on this server. */
function connectorUrl(env) {
  const value = readEnv('CONNECTOR_URL', CONNECTOR_RELEASE, env);
  if (!URL.canParse(value) || new URL(value).protocol !== 'https:')
    throw new Error('SIDEWAKE_CONNECTOR_URL must be an https:// address');
  return value;
}

function masterKey(env, production, root) {
  const configured = readEnv('MASTER_KEY', '', env);
  if (production && !configured) throw new Error('Production requires SIDEWAKE_MASTER_KEY');
  const keyPath = join(root, 'development.key');
  if (!configured && !existsSync(keyPath)) writeFileSync(keyPath, randomBytes(32), { mode: 0o600 });
  const key = configured ? Buffer.from(configured, 'base64') : readFileSync(keyPath);
  if (key.length !== 32) throw new Error('SIDEWAKE_MASTER_KEY must decode to 32 bytes');
  return key;
}

export function vpnConfig(env = process.env) {
  // An installation that says nothing keeps its VPN.
  const mode = readEnv('NETWORK', 'vpn', env);
  if (!['vpn', 'wifi'].includes(mode)) throw new Error('SIDEWAKE_NETWORK must be vpn or wifi');
  return {
    mode,
    publicKey: readEnv('WG_PUBLIC_KEY', '', env),
    endpoint: readEnv('WG_ENDPOINT', '', env),
    prefix: readEnv('WG_PREFIX', '10.77.0', env),
    // AmneziaWG obfuscation, which must match the server interface. None means plain WireGuard.
    awg: AWG_NAMES.map((name) => [name, readEnv(`AWG_${name.toUpperCase()}`, '', env)]).filter(
      ([, value]) => value !== '',
    ),
  };
}

/* The one place that reads the environment of the portal. */
export function loadConfig(env = process.env, { cwd = process.cwd() } = {}) {
  const production = env.NODE_ENV === 'production';
  const setupToken = readEnv('SETUP_TOKEN', '', env);
  const origin = readEnv('ORIGIN', '', env);
  if (production && !setupToken)
    throw new Error('Production requires SIDEWAKE_SETUP_TOKEN for first administrator setup');
  if (production && !origin.startsWith('https://'))
    throw new Error('Production requires HTTPS SIDEWAKE_ORIGIN');
  const listenHost = readEnv('LISTEN_HOST', '127.0.0.1', env);
  // Anybody who reaches the portal could otherwise claim the first administrator account.
  const setupTokenRequired = production || !isLoopback(listenHost);
  if (setupTokenRequired && !setupToken)
    throw new Error(
      'Listening on the network requires SIDEWAKE_SETUP_TOKEN. Run npm run init:local to create one.',
    );
  const port = Number(env.PORT || 4311);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('PORT is not valid');
  const vpn = vpnConfig(env);
  const connector = connectorUrl(env);
  // Last, so a wrong setting leaves no folders behind.
  const paths = ensurePaths(resolve(cwd, readEnv('DATA_DIR', '.data', env)));
  return {
    production,
    port,
    listenHost,
    paths,
    masterKey: masterKey(env, production, paths.root),
    setupToken,
    setupTokenRequired,
    origin,
    trustProxy: production ? readEnv('TRUST_PROXY', 'loopback', env) : null,
    engine: { url: env.ALTKEEPER_URL || '', pin: env.ALTKEEPER_PIN || '' },
    vpn,
    smtp: {
      host: env.SMTP_HOST || '',
      port: Number(env.SMTP_PORT || 587),
      secure: env.SMTP_SECURE === '1',
      user: env.SMTP_USER || '',
      password: env.SMTP_PASSWORD || '',
      from: env.SMTP_FROM || '',
    },
    allowPrivateLinks: readEnv('ALLOW_PRIVATE_LINKS', '', env) === '1',
    workerDisabled: readEnv('WORKER_DISABLED', '', env) === '1',
    distDir: resolve(cwd, 'dist'),
    connectorDir: resolve(cwd, 'connector', 'bin'),
    connectorUrl: connector,
  };
}
