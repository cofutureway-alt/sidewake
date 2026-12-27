// The real entry point as its own process.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { hashToken, passwordHash } from '../../server/lib/security.mjs';
import { createClient } from '../helpers/client.mjs';
import { createOldDatabase } from '../helpers/old-database.mjs';
import { PASSWORD, setupAdmin, startPortal } from '../helpers/portal.mjs';
import { buildIpa, makePng } from '../helpers/sample-ipa.mjs';

function folder(t) {
  const dir = mkdtempSync(join(tmpdir(), 'sidewake-server-'));
  // Hooks run in order: the processes that use the folder stop before it is removed.
  const stops = [];
  t.after(async () => {
    for (const stop of stops) await stop();
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  });
  return { dir, stops };
}

async function start(env) {
  const clean = Object.fromEntries(
    Object.entries(process.env).filter(
      ([name]) => !/^(SIDEWAKE|ETSAWAA|ALTKEEPER|SMTP)_/.test(name),
    ),
  );
  // Run outside the project so that no .env of this machine is read.
  const child = spawn(process.execPath, [resolve('server/index.mjs')], {
    cwd: env.cwd.dir,
    env: { ...clean, PORT: '0', ...env.vars },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const stop = async () => {
    if (child.exitCode !== null || child.signalCode) return;
    child.kill();
    await once(child, 'exit');
  };
  env.cwd.stops.push(stop);
  let errors = '';
  child.stderr.on('data', (chunk) => (errors += chunk));
  const url = await new Promise((accept, reject) => {
    const timer = setTimeout(() => reject(new Error(`Startup timed out: ${errors}`)), 30000);
    child.once('exit', (code) => reject(new Error(`Server exited ${code}: ${errors}`)));
    child.stdout.on('data', (chunk) => {
      const found = /API (http:\/\/\S+)/.exec(chunk);
      if (!found) return;
      clearTimeout(timer);
      accept(found[1]);
    });
  });
  return { url, stop };
}

test('public production setup needs the private token and never returns it', async (t) => {
  const cwd = folder(t);
  const token = randomBytes(32).toString('hex');
  const server = await start({
    cwd,
    vars: {
      NODE_ENV: 'production',
      SIDEWAKE_ORIGIN: 'https://apps.example.invalid',
      SIDEWAKE_DATA_DIR: 'data',
      SIDEWAKE_MASTER_KEY: randomBytes(32).toString('base64'),
      SIDEWAKE_SETUP_TOKEN: token,
    },
  });
  const visitor = createClient(server.url);
  const session = await visitor.get('/session');
  assert.equal(session.body.setup_token_required, true);
  assert.ok(!JSON.stringify(session.body).includes(token));
  const body = { name: 'Bootstrap', email: 'boot@example.invalid', password: PASSWORD };
  assert.equal((await visitor.post('/setup', body)).status, 403);
  const done = await visitor.post('/setup', { ...body, setup_token: token });
  assert.equal(done.status, 201, JSON.stringify(done.body));
  assert.match(done.headers.get('set-cookie'), /Secure/);
  assert.equal((await visitor.post('/setup', { ...body, setup_token: token })).status, 409);
});

test('an installation from before the rename is upgraded in place', async (t) => {
  const cwd = folder(t);
  const data = join(cwd.dir, 'data');
  mkdirSync(join(data, 'ipas'), { recursive: true });
  const ipa = join(data, 'ipas', 'old.ipa');
  writeFileSync(
    ipa,
    buildIpa({
      bundle: 'com.example.chat',
      build: '7',
      extensions: ['Share', 'Widget'],
      icon: makePng(120),
    }),
  );
  const token = randomBytes(32).toString('hex');
  const db = new DatabaseSync(join(data, 'etsawaa.sqlite'));
  createOldDatabase(db, { ipa, passwordHash: passwordHash(PASSWORD) });
  db.prepare("UPDATE apps SET icon_file=NULL WHERE id='chat'").run();
  db.prepare("INSERT INTO sessions VALUES(?,'owner',?)").run(
    hashToken(token),
    Date.now() + 3600000,
  );
  db.close();

  const env = {
    cwd,
    vars: { ETSAWAA_DATA_DIR: 'data', ETSAWAA_MASTER_KEY: randomBytes(32).toString('base64') },
  };
  let server = await start(env);
  const client = createClient(server.url, { header: 'X-Etsawaa-Client' });
  client.cookie = `etsawaa=${token}`;
  const read = async () => (await client.get('/state')).body;
  let chat;
  // Extension names are read from the old file after the server starts.
  for (let attempt = 0; attempt < 200; attempt += 1) {
    chat = (await read()).apps.find((app) => app.id === 'chat');
    if (chat?.latest?.extensions.length) break;
    await new Promise((done) => setTimeout(done, 10));
  }
  assert.equal(chat.category, 'Communication');
  assert.deepEqual(chat.latest.extensions, ['Share', 'Widget']);
  assert.equal(chat.latest.build, '7');
  assert.ok(chat.icon_url);
  assert.equal(existsSync(join(data, 'sidewake.sqlite')), false, 'the live file is not renamed');
  assert.equal(
    (await client.post('/login', { email: 'owner@example.invalid', password: PASSWORD })).status,
    200,
  );

  await server.stop();
  server = await start(env);
  const again = createClient(server.url);
  again.cookie = client.cookie;
  const state = (await again.get('/state')).body;
  assert.equal(state.user.role, 'admin', 'sessions survive a restart');
  assert.equal(state.apps.find((app) => app.id === 'chat').versions.length, 1);
});

test('the attempt limit cannot be escaped with a made-up email', async (t) => {
  const portal = await startPortal(t);
  await setupAdmin(portal);
  const guest = portal.client();
  const statuses = async (path, body, times) => {
    const seen = [];
    for (let index = 0; index < times; index += 1)
      seen.push((await guest.post(path, body(index))).status);
    return seen;
  };
  const made = (index) => `guess${index}@example.invalid`;
  const reset = await statuses(
    '/account/reset',
    (index) => ({ token: 'a'.repeat(64), password: PASSWORD, email: made(index) }),
    21,
  );
  assert.equal(reset.at(-1), 429);
  const setup = await statuses('/setup', (index) => ({ email: made(index) }), 21);
  assert.equal(setup.at(-1), 429);
  // Signing in is counted per account, with a ceiling over all accounts of one address.
  const login = await statuses('/login', (index) => ({ email: made(index), password: 'x' }), 101);
  assert.equal(login.at(-1), 429);
});

test("a broken request is the caller's fault, not a server error", async (t) => {
  const portal = await startPortal(t);
  const admin = await setupAdmin(portal);
  const url = await admin.get('/apps/%E0%A4%A/icon');
  assert.deepEqual([url.status, url.body.code], [400, 'bad_request']);
  const upload = async (type, body) => {
    const response = await fetch(`${portal.url}/api/pairing/unknown/upload`, {
      method: 'POST',
      headers: { 'X-Sidewake-Client': 'connector', 'Content-Type': type },
      body,
    });
    return [response.status, (await response.json()).code];
  };
  const cut = '--x\r\nContent-Disposition: form-data; name="pairing"; filename="a"\r\n\r\nabc';
  assert.deepEqual(await upload('multipart/form-data; boundary=x', cut), [400, 'bad_file']);
  assert.deepEqual(await upload('multipart/form-data', 'abc'), [400, 'bad_file']);
});
