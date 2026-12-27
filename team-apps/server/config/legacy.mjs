/* The only file that knows the names from before the project became Sidewake.
   An existing installation keeps its .env, database, cookie and tools through these. */

export const PREFIX = 'SIDEWAKE_';
const LEGACY_PREFIX = 'ETSAWAA_';

/* Reads SIDEWAKE_<name>, falling back to the earlier name. An empty value counts as unset. */
export function readEnv(name, fallback, env = process.env) {
  return env[`${PREFIX}${name}`] || env[`${LEGACY_PREFIX}${name}`] || fallback;
}

export const COOKIE = 'sidewake';
export const LEGACY_COOKIE = 'etsawaa';

export const CLIENT_HEADERS = ['X-Sidewake-Client', 'X-Etsawaa-Client'];

export const DATABASE_FILE = 'sidewake.sqlite';
export const LEGACY_DATABASE_FILE = 'etsawaa.sqlite';

export const ENGINE_USER = 'etsawaa';
export const ENGINE_PRODUCTS = ['Sidewake', 'Etsawaa Team Apps'];

/* The engine reads either spelling, so both are sent. */
export const engineHeaders = (name, value) => ({
  [`X-Sidewake-${name}`]: value,
  [`X-Etsawaa-${name}`]: value,
});

/* Part of the encrypted backup format: written and authenticated as it is. */
export const BACKUP_MAGIC = 'ETSAWAA-BACKUP-1\n';

export const CONNECTOR_FILE = 'Sidewake-Connector.exe';

/* Design examples that early portal versions seeded into the catalogue. */
export const DEMO_APPS = [
  ['etsawaa-work', 'com.etsawaa.workspace'],
  ['etsawaa-people', 'com.etsawaa.people'],
  ['etsawaa-connect', 'com.etsawaa.connect'],
  ['etsawaa-drive', 'com.etsawaa.drive'],
];
