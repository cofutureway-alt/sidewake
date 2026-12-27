// All the sample data: two people, a library, their phones and a few days of history.
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Readable } from 'node:stream';
import { setTimeout as sleep } from 'node:timers/promises';
import { passwordHash, seal } from '../../server/lib/security.mjs';
import { say } from '../../server/messages/index.mjs';
import { notify } from '../../server/services/notifications.mjs';
import { pairingFile } from '../../tests/helpers/portal.mjs';
import { buildIpa } from '../../tests/helpers/sample-ipa.mjs';
import { accountState, signed, udidOf } from './engine.mjs';

export const ACCOUNTS = {
  password: 'sidewake-demo',
  admin: { name: 'Alex', email: 'alex@example.com', role: 'admin' },
  member: { name: 'Sam', email: 'sam@example.com', role: 'member' },
};

export const icon = (name) => readFileSync(new URL(`./icons/${name}.png`, import.meta.url));

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const ago = (days) => new Date(Date.now() - days * DAY).toISOString();

// [key, name, category, MB, subtitle, versions oldest first as [version, days ago, notes], extra]
const LIBRARY = [
  [
    'notes',
    'Field Notes',
    'Productivity',
    48,
    'Site notes with photos',
    [
      ['2.1', 64, 'First team release.'],
      ['2.2', 41, 'Photos can be added to a note.'],
      ['2.3', 19, 'Search finds text inside checklists.'],
      ['2.4', 3, 'Faster start and a fix for notes that did not sync.'],
    ],
  ],
  [
    'rota',
    'Rota',
    'People',
    86,
    'Shifts and swaps',
    [
      ['5.0', 52, 'New week view.'],
      ['5.1', 23, 'Ask a colleague to swap a shift.'],
      ['5.2', 2, 'Reminders before a shift starts.'],
    ],
  ],
  [
    'dispatch',
    'Dispatch',
    'Communication',
    214,
    'Jobs for the crews',
    [
      ['3.6', 47, 'Offline job list.'],
      ['3.7', 25, 'Signature capture.'],
      ['3.8', 6, 'A widget with the next job.'],
    ],
    { featured: true, extensions: ['Dispatch Widgets'] },
  ],
  ['tide', 'Tide Chart', 'Tools', 32, 'Tides for the harbour crew', [['1.4', 30, '']]],
  ['trail', 'Trailhead', 'Tools', 157, 'Offline route maps', [['4.0', 26, '']]],
  ['meter', 'Meter Read', 'Productivity', 64, 'Readings without paper', [['2.0', 21, '']]],
  ['shelf', 'Shelf', 'Productivity', 119, 'Stock counts by scanning', [['1.9', 15, '']]],
  [
    'sketch',
    'Sketchpad',
    'Tools',
    392,
    'Still being tried out',
    [['0.9', 8, '']],
    { published: false },
  ],
];

// Apps on a phone as [key, days of certificate left, version index (latest when missing)].
const PHONES = [
  {
    owner: 'admin',
    name: 'Studio iPhone',
    ios: '18.2',
    created: 40,
    apps: [
      ['trail', 6],
      ['meter', 5],
      ['dispatch', 4],
    ],
  },
  {
    owner: 'admin',
    name: 'Travel iPhone',
    ios: '17.6',
    created: 33,
    away: true,
    apps: [
      ['notes', 4],
      ['tide', 5],
    ],
  },
  { owner: 'admin', name: 'Workshop iPhone', ios: null, created: 1, fresh: true, apps: [] },
  {
    owner: 'admin',
    name: "Alex's iPhone",
    ios: '18.3',
    created: 0.5,
    apps: [
      ['notes', 6, 2],
      ['rota', 5, 1],
      ['dispatch', 2],
      ['tide', 1],
      ['shelf', -1],
    ],
  },
  {
    owner: 'member',
    name: "Sam's iPhone",
    ios: '18.1',
    created: 20,
    apps: [
      ['rota', 6],
      ['shelf', 4],
    ],
  },
];

async function addLibrary(db, services, userId) {
  const library = {};
  for (const [key, name, category, megabytes, subtitle, versions, extra = {}] of LIBRARY) {
    const app = {
      name,
      bundle: `com.example.${name.toLowerCase().replaceAll(' ', '')}`,
      versions: [],
    };
    for (const [index, [version, days, notes]] of versions.entries()) {
      const bytes = buildIpa({
        name,
        bundle: app.bundle,
        version,
        build: String(100 + index),
        icon: icon(key),
        extensions: extra.extensions,
      });
      const { imports } = services;
      const { id } = imports.createFromFile({ userId, fileName: `${key}.ipa`, size: bytes.length });
      await imports.writeChunk(id, 0, Readable.from([bytes]));
      while (imports.get(id).phase !== 'ready') {
        if (imports.get(id).phase === 'failed') throw new Error(imports.get(id).error);
        await sleep(5);
      }
      const published = await imports.publish(
        id,
        {
          app_id: app.id,
          subtitle,
          description: `A sample app. The Sidewake demo makes it up, so nothing here can reach a real iPhone.`,
          category,
          notes,
          published: app.id ? true : (extra.published ?? true),
          featured: extra.featured,
        },
        userId,
      );
      app.id = published.app.id;
      // Dates and sizes are set here: nobody wants hundreds of MB written for a demo.
      const size = Math.round((megabytes - (versions.length - 1 - index) * 2) * 1_000_000);
      const stamp = ago(days);
      db.prepare('UPDATE app_versions SET size=?,created_at=? WHERE id=?').run(
        size,
        stamp,
        published.version_id,
      );
      db.prepare('UPDATE apps SET size=?,updated_at=?,created_at=MIN(created_at,?) WHERE id=?').run(
        size,
        stamp,
        stamp,
        app.id,
      );
      app.versions.push({ id: published.version_id, version });
    }
    library[key] = app;
  }
  return library;
}

function addPhone(db, config, services, userId, phone, library) {
  const id = randomUUID();
  const seen = phone.fresh ? null : phone.away ? ago(1) : ago(0);
  const state = {
    account: accountState(!phone.fresh),
    login: { phase: '', code_error: false },
    phone: {
      reachable: phone.fresh ? null : !phone.away,
      checked_at: seen && Math.floor(Date.parse(seen) / 1000),
      checking: false,
      ios_version: phone.ios,
      error: false,
    },
    apps: phone.apps.map(([key, days]) => ({
      bundle: signed(library[key].bundle),
      label: library[key].name,
      expires: new Date(Date.now() + days * DAY + 300_000).toISOString(),
      members: [],
    })),
    vault_configured: true,
  };
  db.prepare(
    `INSERT INTO devices(id,user_id,name,status,created_at,engine_profile,udid,ios_version,
      checked_at,engine_state) VALUES(?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    id,
    userId,
    phone.name,
    phone.fresh ? 'pairing_uploaded' : 'verified',
    ago(phone.created),
    `device-${id}`,
    phone.fresh ? null : udidOf(id),
    phone.ios,
    seen,
    phone.fresh ? null : JSON.stringify(state),
  );
  db.prepare('INSERT INTO secrets VALUES(?,?)').run(id, seal(pairingFile(), config.masterKey, id));
  // The half-finished phone has no VPN profile yet: creating it is the next setup step.
  if (!phone.fresh) services.vpn.provision({ id, vpn_ip: null });
  for (const [index, [key, days, at]] of phone.apps.entries()) {
    const app = library[key];
    const version = app.versions.at(at ?? -1);
    // A certificate lasts seven days, so its age follows from what is left of it.
    const installed = ago(Math.max(0.1, 7 - days) + index / 100);
    db.prepare(
      `INSERT INTO installations(device_id,app_id,bundle,version,version_id,expires_at,verified_at,
        installed_at) VALUES(?,?,?,?,?,?,?,?)`,
    ).run(
      id,
      app.id,
      signed(app.bundle),
      version.version,
      version.id,
      state.apps[index].expires,
      installed,
      installed,
    );
  }
  return { id, userId, name: phone.name, expires: state.apps.map((app) => app.expires) };
}

function addJob(
  db,
  phone,
  app,
  { kind = 'install', status = 'succeeded', days, key, source = 'manual', expiry = null },
) {
  const names = { device: phone.name, app: app.name };
  const messageKey = key ?? (kind === 'renew' ? 'job.renewDone' : 'job.installDone');
  const version = app.versions.at(-1);
  const finished = ago(days);
  const created = new Date(Date.parse(finished) - 40_000).toISOString();
  db.prepare(
    `INSERT INTO jobs(id,user_id,device_id,app_id,kind,status,message,message_key,created_at,phase,
      dispatched,updated_at,finished_at,started_at,version_id,artifact_version,source,previous_expiry)
      VALUES(?,?,?,?,?,?,?,?,?,'execute',1,?,?,?,?,?,?,?)`,
  ).run(
    randomUUID(),
    phone.userId,
    phone.id,
    app.id,
    kind,
    status,
    say(messageKey, names),
    messageKey,
    created,
    finished,
    finished,
    created,
    version.id,
    version.version,
    source,
    expiry,
  );
}

function notice(db, phone, title, detail, { days, unread = false, kind = 'success', app, dedupe }) {
  const key = dedupe ?? randomUUID();
  const names = { device: phone.name, app: app.name };
  notify(db, phone.userId, {
    title: say(title, names),
    detail: say(detail, names),
    kind,
    dedupe: key,
    deviceId: phone.id,
    appId: app.id,
  });
  db.prepare('UPDATE notifications SET created_at=?,read_at=? WHERE dedupe=?').run(
    ago(days),
    unread ? null : ago(days),
    key,
  );
}

export async function seed({ db, config, services }) {
  const users = {};
  for (const role of ['admin', 'member']) {
    const { name, email } = ACCOUNTS[role];
    users[role] = randomUUID();
    db.prepare('INSERT INTO users(id,name,email,password,role) VALUES(?,?,?,?,?)').run(
      users[role],
      name,
      email,
      passwordHash(ACCOUNTS.password),
      role,
    );
  }
  const library = await addLibrary(db, services, users.admin);
  const phones = {};
  for (const phone of PHONES)
    phones[phone.name] = addPhone(db, config, services, users[phone.owner], phone, library);

  const alex = phones["Alex's iPhone"];
  const studio = phones['Studio iPhone'];
  const travel = phones['Travel iPhone'];
  const { notes, rota, dispatch, tide, trail, meter, shelf } = library;
  addJob(db, travel, notes, { days: 3 });
  addJob(db, travel, tide, { days: 2 });
  addJob(db, studio, trail, { days: 1 });
  addJob(db, studio, meter, { days: 2.1 });
  addJob(db, studio, shelf, { days: 0.8, status: 'needs_review', key: 'job.interrupted' });
  addJob(db, alex, notes, { days: 1.2 });
  addJob(db, alex, rota, { days: 2.2 });
  addJob(db, travel, meter, { days: 1.1, status: 'failed', key: 'fail.timeout' });
  // Automatic renewal already had its one try for these, so they stay as they are.
  for (const [index, app] of [dispatch, tide, shelf].entries())
    addJob(db, alex, app, {
      kind: 'renew',
      status: 'failed',
      key: 'fail.timeout',
      source: 'scheduler',
      expiry: alex.expires[index + 2],
      days: 0.3 + index / 20,
    });
  for (const [index, app] of [dispatch, tide, shelf].entries())
    notice(db, alex, 'notice.renewalDue', 'notice.renewalDetail', {
      app,
      days: 1,
      kind: 'renewal',
      dedupe: `renewal:${alex.id}:${app.id}:${alex.expires[index + 2]}`,
    });
  notice(db, studio, 'notice.installed', 'job.installDone', { app: trail, days: 1 });
  notice(db, studio, 'notice.review', 'job.interrupted', {
    app: shelf,
    days: 0.8,
    unread: true,
    kind: 'error',
  });
  notice(db, alex, 'notice.failed', 'fail.timeout', {
    app: tide,
    days: 0.3,
    unread: true,
    kind: 'error',
  });

  const ids = (test) => PHONES.filter(test).map((phone) => phones[phone.name].id);
  return { connected: ids((p) => !p.fresh), away: ids((p) => p.away) };
}
