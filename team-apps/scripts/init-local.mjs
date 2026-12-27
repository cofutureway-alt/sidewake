import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'dotenv';
import { PREFIX, readEnv } from '../server/config/legacy.mjs';
const appRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
process.chdir(appRoot);
const path = resolve('.env');
const current = existsSync(path) ? readFileSync(path, 'utf8') : '';
const configured = parse(current);
const dataDir = readEnv('DATA_DIR', '.data', configured);
const developmentKey = resolve(dataDir, 'development.key');
// Keys of a VPN server mean an installation that uses one; a new computer is at home.
const network = readEnv('WG_PUBLIC_KEY', '', configured) ? 'vpn' : 'wifi';
const values = {
  PORT: '4311',
  [`${PREFIX}DATA_DIR`]: '.data',
  ALTKEEPER_URL: 'http://127.0.0.1:8787',
  ALTKEEPER_PIN: randomBytes(32).toString('base64url'),
  ALTKEEPER_VAULT_KEY: randomBytes(32).toString('hex'),
  [`${PREFIX}MASTER_KEY`]: existsSync(developmentKey)
    ? readFileSync(developmentKey).toString('base64')
    : randomBytes(32).toString('base64'),
  [`${PREFIX}NETWORK`]: network,
  [`${PREFIX}SETUP_TOKEN`]: randomBytes(24).toString('hex'),
  [`${PREFIX}BACKUP_KEY`]: randomBytes(32).toString('base64'),
};
// A value already set under an earlier name counts as configured: a second key would replace it.
const isSet = (key) =>
  key.startsWith(PREFIX) ? !!readEnv(key.slice(PREFIX.length), '', configured) : !!configured[key];
const additions = Object.entries(values)
  .filter(([key]) => !isSet(key))
  .map(([key, value]) => `${key}=${value}`);
mkdirSync(resolve(dataDir), { recursive: true, mode: 0o700 });
if (additions.length)
  writeFileSync(path, `${current.trimEnd()}\n${additions.join('\n')}\n`, { mode: 0o600 });
console.log(
  'Local configuration is ready. Existing data and keys are preserved. Secrets stay in .env.',
);
