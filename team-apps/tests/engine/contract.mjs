import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { generateKeyPairSync, randomBytes, randomUUID } from 'node:crypto';
import * as plist from 'plist';
import { ENGINE_USER, engineHeaders, readEnv } from '../../server/config/legacy.mjs';
const binary = resolve(
  readEnv('TEST_ENGINE_BIN', '') ||
    (process.platform === 'win32' ? '../engine/bin/altkeeper.exe' : '../engine/bin/altkeeper'),
);

test('compiled Rust engine: authenticated v2 profiles, encrypted pairing, durable failure receipts and revoke', async (t) => {
  assert.ok(existsSync(binary), 'Run "npm run engine" before test:engine');
  const dir = mkdtempSync(join(tmpdir(), 'sidewake-engine-contract-'));
  const pin = randomBytes(24).toString('hex'),
    vault = randomBytes(32).toString('hex');
  let child;
  async function start() {
    child = spawn(binary, ['serve', '--bind', '127.0.0.1:8791', '--dir', dir], {
      windowsHide: true,
      env: {
        ...process.env,
        ALTKEEPER_WEB_PIN: pin,
        ALTKEEPER_VAULT_KEY: vault,
        ALTKEEPER_NO_USB: '1',
        ALTKEEPER_NO_AUTO_PAIR: '1',
        ALTKEEPER_NO_LOCAL_ANISETTE: '1',
        ALTKEEPER_LANG: 'en',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const until = Date.now() + 90000;
    while (Date.now() < until) {
      if (child.exitCode !== null) throw new Error('Engine process exited before health check');
      try {
        if ((await request('/team/health')).ok) return;
      } catch {
        /* startup */
      }
      await new Promise((r) => setTimeout(r, 250));
    }
    throw new Error('Engine health startup timeout');
  }
  async function request(
    path,
    { method = 'GET', body, profile, headers = {}, authorized = true } = {},
  ) {
    return fetch(`http://127.0.0.1:8791/api${path}`, {
      method,
      headers: {
        ...(authorized
          ? { Authorization: `Basic ${Buffer.from(`${ENGINE_USER}:${pin}`).toString('base64')}` }
          : {}),
        'X-Requested-With': 'altkeeper',
        ...(profile ? { 'X-AltKeeper-Device': profile } : {}),
        ...(body && !(body instanceof FormData) ? { 'Content-Type': 'application/json' } : {}),
        ...headers,
      },
      body: body instanceof FormData ? body : body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(5000),
    });
  }
  t.after(async () => {
    if (child && child.exitCode === null) {
      child.kill();
      await once(child, 'exit');
    }
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  });
  await start();
  assert.equal((await request('/team/health', { authorized: false })).status, 401);
  const profile = `device-${randomUUID()}`;
  assert.equal(
    (
      await request('/team/profile', {
        method: 'POST',
        body: { id: profile, name: 'Contract test phone' },
      })
    ).status,
    201,
  );
  assert.equal(
    (
      await request('/team/profile', {
        method: 'POST',
        body: { id: profile, name: 'Contract test phone' },
      })
    ).status,
    200,
  );
  let state = await (await request('/team/state', { profile })).json();
  assert.equal(state.device_profile_id, profile);
  assert.equal(state.vault_configured, true);
  assert.equal(state.pairing_present, false);
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const pairing = Buffer.from(
    plist.build({
      identifier: randomUUID(),
      private_key: privateKey.export({ type: 'pkcs8', format: 'der' }).subarray(-32),
      public_key: publicKey.export({ type: 'spki', format: 'der' }).subarray(-32),
    }),
  );
  const response = await request('/team/pairing', {
    method: 'POST',
    profile,
    body: { pairing_base64: pairing.toString('base64'), addresses: ['10.77.0.2:49152'] },
  });
  assert.equal(response.status, 200, await response.clone().text());
  const saved = readFileSync(join(dir, 'devices', profile, 'rp-pairing.plist'));
  assert.equal(saved.subarray(0, 8).toString(), 'ETSAWAA1');
  assert.ok(!saved.includes(Buffer.from('<?xml')));
  state = await (await request('/team/state', { profile })).json();
  assert.equal(state.pairing_present, true);
  assert.equal(state.phone.reachable, null);
  const operation = randomUUID(),
    form = new FormData();
  form.set('ipa', new Blob(['not-dispatched-without-an-account']), 'test.ipa');
  // The engine refuses before it has read the file, so its answer can be lost while the file is
  // still being sent. The portal relies on the receipt, which must be there either way.
  const refusal = await request('/team/install', {
    method: 'POST',
    profile,
    body: form,
    headers: engineHeaders('Operation', operation),
  }).catch((error) => error);
  if (refusal instanceof Response)
    assert.equal(refusal.status, 400, 'No Apple account means no Apple/network signing call');
  else assert.match(refusal.cause?.code ?? String(refusal), /^(EPIPE|ECONNRESET|UND_ERR_SOCKET)$/);
  state = await (await request('/team/state', { profile })).json();
  assert.equal(state.operation.id, operation);
  assert.equal(state.operation.ok, false);
  child.kill();
  await once(child, 'exit');
  await start();
  state = await (await request('/team/state', { profile })).json();
  assert.equal(state.operation.id, operation);
  assert.equal(state.operation.ok, false);
  assert.equal(state.pairing_present, true);
  assert.equal((await request('/team/revoke', { method: 'POST', profile, body: {} })).status, 200);
  assert.equal(existsSync(join(dir, 'devices', profile, 'rp-pairing.plist')), false);
  assert.equal(
    (await (await request('/devices')).json()).selected,
    'default',
    'Portal operations never switch the default engine profile',
  );
});
