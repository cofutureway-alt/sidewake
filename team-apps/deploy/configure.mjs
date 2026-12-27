import { mkdirSync, existsSync, writeFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';
import { wireGuardKeys } from '../server/vpn.mjs';
const dir = dirname(fileURLToPath(import.meta.url));
const args = Object.fromEntries(
  process.argv.slice(2).map((value) => {
    const at = value.indexOf('=');
    return [value.slice(0, at), value.slice(at + 1)];
  }),
);
const domain = args['--domain'],
  endpoint = args['--vpn-endpoint'];
if (
  !domain ||
  !/^(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]*[a-zA-Z0-9])?\.)+[a-zA-Z]{2,}$/.test(domain) ||
  !endpoint ||
  !/^[a-zA-Z0-9.-]+:\d{1,5}$/.test(endpoint) ||
  +endpoint.split(':')[1] < 1 ||
  +endpoint.split(':')[1] > 65535
)
  throw new Error(
    'Usage: node deploy/configure.mjs --domain=apps.example.com --vpn-endpoint=vpn.example.com:51820',
  );
if (existsSync(resolve(dir, '.env')))
  throw new Error('Deployment keys already exist and will never be overwritten.');
const keys = wireGuardKeys();
const env = {
  APP_DOMAIN: domain,
  SIDEWAKE_ORIGIN: `https://${domain}`,
  SIDEWAKE_MASTER_KEY: randomBytes(32).toString('base64'),
  SIDEWAKE_SETUP_TOKEN: randomBytes(32).toString('hex'),
  ALTKEEPER_PIN: randomBytes(32).toString('base64url'),
  ALTKEEPER_VAULT_KEY: randomBytes(32).toString('hex'),
  SIDEWAKE_WG_PUBLIC_KEY: keys.publicKey,
  SIDEWAKE_WG_ENDPOINT: endpoint,
  SIDEWAKE_WG_PREFIX: '10.77.0',
  SIDEWAKE_WG_INTERFACE: 'wg-sidewake',
  SIDEWAKE_LISTEN_HOST: '127.0.0.1',
  SIDEWAKE_TRUST_PROXY: 'loopback',
  SMTP_HOST: '',
  SMTP_PORT: '587',
  SMTP_SECURE: '0',
  SMTP_FROM: '',
  SMTP_USER: '',
  SMTP_PASSWORD: '',
  SIDEWAKE_BACKUP_KEY: randomBytes(32).toString('base64'),
  ALTKEEPER_ANISETTE_URL: '',
  ENGINE_NO_LOCAL_ANISETTE: '1',
};
for (const path of ['runtime/portal/vpn', 'runtime/engine'])
  mkdirSync(resolve(dir, path), { recursive: true, mode: 0o700 });
writeFileSync(
  resolve(dir, '.env'),
  Object.entries(env)
    .map(([key, value]) => `${key}=${value}`)
    .join('\n') + '\n',
  { mode: 0o600 },
);
writeFileSync(
  resolve(dir, 'runtime/wg-sidewake.conf'),
  `[Interface]\nPrivateKey = ${keys.privateKey}\nAddress = 10.77.0.1/24\nListenPort = ${endpoint.split(':')[1]}\n`,
  { mode: 0o600 },
);
console.log('Deployment files created. Keep deploy/.env and runtime/wg-sidewake.conf private.');
