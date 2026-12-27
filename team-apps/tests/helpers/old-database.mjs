// A database as the first release left it: Arabic categories and texts, no versions.
// Arabic is written as escapes so that no source file contains it.
const CATEGORY = {
  productivity: '\u0627\u0644\u0625\u0646\u062a\u0627\u062c\u064a\u0629',
  people: '\u0627\u0644\u0645\u0648\u0627\u0631\u062f \u0627\u0644\u0628\u0634\u0631\u064a\u0629',
  communication: '\u0627\u0644\u062a\u0648\u0627\u0635\u0644',
  tools: '\u0627\u0644\u0623\u062f\u0648\u0627\u062a',
};
export const OLD_TEXT = '\u062a\u0645 \u0627\u0644\u062a\u062b\u0628\u064a\u062a';

export function createOldDatabase(
  db,
  { ipa = 'C:\\data\\ipas\\old.ipa', passwordHash = 'hash' } = {},
) {
  db.exec(`
    CREATE TABLE users(id TEXT PRIMARY KEY, name TEXT NOT NULL, email TEXT UNIQUE NOT NULL, password TEXT NOT NULL, role TEXT NOT NULL, disabled INTEGER NOT NULL DEFAULT 0, lang TEXT NOT NULL DEFAULT 'ar');
    CREATE TABLE sessions(token TEXT PRIMARY KEY, user_id TEXT REFERENCES users(id), expires INTEGER NOT NULL);
    CREATE TABLE devices(id TEXT PRIMARY KEY, user_id TEXT REFERENCES users(id), name TEXT NOT NULL, vpn_ip TEXT UNIQUE, status TEXT NOT NULL, created_at TEXT NOT NULL);
    CREATE TABLE apps(id TEXT PRIMARY KEY, name TEXT NOT NULL, subtitle TEXT NOT NULL, description TEXT NOT NULL, category TEXT NOT NULL, version TEXT NOT NULL, bundle TEXT NOT NULL, size INTEGER DEFAULT 0, color TEXT NOT NULL, glyph TEXT NOT NULL, file TEXT, sha256 TEXT, min_ios TEXT, extensions INTEGER DEFAULT 0, featured INTEGER DEFAULT 0, sample INTEGER DEFAULT 0, created_at TEXT NOT NULL, icon_file TEXT, published INTEGER NOT NULL DEFAULT 1, updated_at TEXT);
    CREATE TABLE jobs(id TEXT PRIMARY KEY, user_id TEXT REFERENCES users(id), device_id TEXT REFERENCES devices(id), app_id TEXT REFERENCES apps(id), kind TEXT NOT NULL, status TEXT NOT NULL, message TEXT NOT NULL, created_at TEXT NOT NULL, message_key TEXT, message_vars TEXT, updated_at TEXT);
    CREATE TABLE events(id TEXT PRIMARY KEY, user_id TEXT, title TEXT NOT NULL, detail TEXT NOT NULL, created_at TEXT NOT NULL, keys TEXT);
    CREATE TABLE settings(user_id TEXT PRIMARY KEY REFERENCES users(id), data TEXT NOT NULL);
    CREATE TABLE installations(device_id TEXT NOT NULL REFERENCES devices(id), app_id TEXT NOT NULL REFERENCES apps(id), bundle TEXT NOT NULL, version TEXT NOT NULL, expires_at TEXT NOT NULL, verified_at TEXT NOT NULL, auto_renew INTEGER NOT NULL DEFAULT 1, PRIMARY KEY(device_id,app_id));
    CREATE TABLE notifications(id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), title TEXT NOT NULL, detail TEXT NOT NULL, kind TEXT NOT NULL, read_at TEXT, created_at TEXT NOT NULL, dedupe TEXT UNIQUE, email_state TEXT NOT NULL DEFAULT 'pending', keys TEXT);
  `);
  const when = '2026-01-01T00:00:00.000Z';
  const run = (sql, ...values) => db.prepare(sql).run(...values);
  run(
    "INSERT INTO users(id,name,email,password,role) VALUES('owner','Owner','owner@example.invalid',?,'admin')",
    passwordHash,
  );
  run("INSERT INTO devices VALUES('phone','owner','My phone','10.77.0.2','verified',?)", when);
  const app = (id, name, category, version, file, extra = {}) =>
    run(
      `INSERT INTO apps(id,name,subtitle,description,category,version,bundle,color,glyph,file,extensions,sample,created_at,icon_file)
       VALUES(?,?,'','An old description',?,?,?,'#fff','box',?,?,?,?,?)`,
      id,
      name,
      category,
      version,
      extra.bundle ?? `com.example.${id}`,
      file,
      extra.extensions ?? 0,
      extra.sample ?? 0,
      when,
      extra.icon ?? null,
    );
  app('chat', 'Chat', CATEGORY.communication, '2.0', ipa, {
    extensions: 2,
    icon: 'C:\\data\\icons\\chat.png',
  });
  app('hr', 'Staff', CATEGORY.people, '1.0', ipa);
  app('mail', 'Mail', CATEGORY.productivity, '3.0', ipa);
  app('draft', 'Draft', CATEGORY.tools, '1.0', null);
  app('odd', 'Odd', 'Games', '1.0', null);
  app('etsawaa-work', 'Demo', CATEGORY.tools, '1.0', null, {
    bundle: 'com.etsawaa.workspace',
    sample: 1,
  });
  const installed = (id, version) =>
    run(
      'INSERT INTO installations(device_id,app_id,bundle,version,expires_at,verified_at) VALUES(?,?,?,?,?,?)',
      'phone',
      id,
      `com.example.${id}`,
      version,
      '2030-01-01T00:00:00.000Z',
      when,
    );
  installed('chat', '2.0');
  installed('mail', '2.5');
  const job = (id, status, message, key, vars) =>
    run(
      "INSERT INTO jobs(id,user_id,device_id,app_id,kind,status,message,created_at,message_key,message_vars) VALUES(?,'owner','phone','chat','install',?,?,?,?,?)",
      id,
      status,
      message,
      when,
      key,
      vars,
    );
  job('done', 'succeeded', OLD_TEXT, 'srv.job.installDone', null);
  job(
    'detail',
    'failed',
    OLD_TEXT,
    'srv.job.withDetail',
    JSON.stringify({ reason: OLD_TEXT, detail: 'certificate revoked' }),
  );
  job('plain', 'failed', OLD_TEXT, null, null);
  run("INSERT INTO events VALUES('1','owner',?,'My phone',?,NULL)", OLD_TEXT, when);
  run(
    "INSERT INTO events VALUES('2','owner',?,'My phone',?,?)",
    OLD_TEXT,
    when,
    JSON.stringify({ title: { key: 'srv.event.deviceAdded' } }),
  );
  run(
    "INSERT INTO notifications(id,user_id,title,detail,kind,created_at,keys) VALUES('n','owner','','','renewal',?,?)",
    when,
    JSON.stringify({
      title: { key: 'srv.notif.renewal' },
      detail: { key: 'srv.notif.renewalDetail', vars: { app: 'Chat', device: 'My phone' } },
    }),
  );
}
