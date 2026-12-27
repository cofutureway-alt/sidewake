/* Tables as the first release made them, plus tables added since. Columns added to
   existing tables are listed in `columns`, so old databases gain them in place. */
export const tables = `
CREATE TABLE IF NOT EXISTS users(id TEXT PRIMARY KEY, name TEXT NOT NULL, email TEXT UNIQUE NOT NULL, password TEXT NOT NULL, role TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY, user_id TEXT REFERENCES users(id), expires INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS devices(id TEXT PRIMARY KEY, user_id TEXT REFERENCES users(id), name TEXT NOT NULL, vpn_ip TEXT UNIQUE, status TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS pairing_sessions(id TEXT PRIMARY KEY, device_id TEXT REFERENCES devices(id), token TEXT UNIQUE, expires INTEGER, used INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS secrets(device_id TEXT PRIMARY KEY REFERENCES devices(id), envelope TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS apps(id TEXT PRIMARY KEY, name TEXT NOT NULL, subtitle TEXT NOT NULL, description TEXT NOT NULL, category TEXT NOT NULL, version TEXT NOT NULL, bundle TEXT NOT NULL, size INTEGER DEFAULT 0, color TEXT NOT NULL, glyph TEXT NOT NULL, file TEXT, sha256 TEXT, min_ios TEXT, extensions INTEGER DEFAULT 0, featured INTEGER DEFAULT 0, sample INTEGER DEFAULT 0, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS jobs(id TEXT PRIMARY KEY, user_id TEXT REFERENCES users(id), device_id TEXT REFERENCES devices(id), app_id TEXT REFERENCES apps(id), kind TEXT NOT NULL, status TEXT NOT NULL, message TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS events(id TEXT PRIMARY KEY, user_id TEXT, title TEXT NOT NULL, detail TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS settings(user_id TEXT PRIMARY KEY REFERENCES users(id), data TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS installations(
  device_id TEXT NOT NULL REFERENCES devices(id), app_id TEXT NOT NULL REFERENCES apps(id),
  bundle TEXT NOT NULL, version TEXT NOT NULL, expires_at TEXT NOT NULL, verified_at TEXT NOT NULL,
  auto_renew INTEGER NOT NULL DEFAULT 1, PRIMARY KEY(device_id,app_id));
CREATE TABLE IF NOT EXISTS apple_logins(
  device_id TEXT PRIMARY KEY REFERENCES devices(id), operation_id TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS vpn_peers(
  device_id TEXT PRIMARY KEY REFERENCES devices(id), public_key TEXT NOT NULL UNIQUE,
  envelope TEXT NOT NULL, state TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS notifications(
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), title TEXT NOT NULL,
  detail TEXT NOT NULL, kind TEXT NOT NULL, read_at TEXT, created_at TEXT NOT NULL,
  dedupe TEXT UNIQUE, email_state TEXT NOT NULL DEFAULT 'pending', keys TEXT);
CREATE TABLE IF NOT EXISTS access_tokens(
  token TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), purpose TEXT NOT NULL,
  expires INTEGER NOT NULL, used INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS app_versions(
  id TEXT PRIMARY KEY, app_id TEXT NOT NULL, version TEXT, build TEXT, size INTEGER, min_ios TEXT,
  extensions TEXT, file TEXT, icon_file TEXT, notes TEXT DEFAULT '', published INTEGER DEFAULT 1,
  source TEXT, source_host TEXT, created_by TEXT, created_at TEXT);
CREATE TABLE IF NOT EXISTS imports(
  id TEXT PRIMARY KEY, user_id TEXT, source TEXT, url TEXT, source_host TEXT, file_name TEXT,
  phase TEXT, bytes INTEGER, total INTEGER, error TEXT, auto_publish INTEGER, metadata TEXT,
  icon_file TEXT, file TEXT, created_at TEXT, updated_at TEXT);
`;

export const columns = {
  devices: {
    engine_profile: 'TEXT',
    pairing_digest: 'TEXT',
    imported_digest: 'TEXT',
    udid: 'TEXT',
    ios_version: 'TEXT',
    checked_at: 'TEXT',
    engine_state: 'TEXT',
    last_error: 'TEXT',
    cleanup_pending: 'INTEGER NOT NULL DEFAULT 0',
  },
  users: {
    disabled: 'INTEGER NOT NULL DEFAULT 0',
    must_change_password: 'INTEGER NOT NULL DEFAULT 0',
    lang: "TEXT NOT NULL DEFAULT 'en'",
  },
  apps: {
    icon_file: 'TEXT',
    published: 'INTEGER NOT NULL DEFAULT 1',
    updated_at: 'TEXT',
    latest_version_id: 'TEXT',
    custom_icon: 'INTEGER NOT NULL DEFAULT 0',
    removed_at: 'TEXT',
  },
  installations: { version_id: 'TEXT', installed_at: 'TEXT' },
  jobs: {
    phase: "TEXT NOT NULL DEFAULT 'prepare'",
    remote_id: 'TEXT',
    dispatched: 'INTEGER NOT NULL DEFAULT 0',
    attempts: 'INTEGER NOT NULL DEFAULT 0',
    next_attempt: 'INTEGER NOT NULL DEFAULT 0',
    deadline: 'INTEGER',
    updated_at: 'TEXT',
    previous_expiry: 'TEXT',
    artifact_version: 'TEXT',
    source: "TEXT NOT NULL DEFAULT 'manual'",
    message_key: 'TEXT',
    message_vars: 'TEXT',
    without_extensions: 'INTEGER NOT NULL DEFAULT 0',
    version_id: 'TEXT',
    from_version: 'TEXT',
    finished_at: 'TEXT',
    started_at: 'TEXT',
    shown_percent: 'REAL',
  },
  events: { keys: 'TEXT' },
  notifications: { keys: 'TEXT', device_id: 'TEXT', app_id: 'TEXT' },
};

export const indexes = `
CREATE INDEX IF NOT EXISTS jobs_pending ON jobs(status,next_attempt,created_at);
CREATE INDEX IF NOT EXISTS jobs_owner ON jobs(user_id,created_at);
CREATE INDEX IF NOT EXISTS jobs_finished ON jobs(user_id,finished_at);
CREATE INDEX IF NOT EXISTS notifications_owner ON notifications(user_id,created_at);
CREATE INDEX IF NOT EXISTS versions_app ON app_versions(app_id,created_at);
CREATE INDEX IF NOT EXISTS apps_bundle ON apps(bundle);
`;
