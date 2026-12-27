import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:net';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'dotenv';
import { lanAddresses, openPort, portalHosts } from '../../server/config/network.mjs';

test('loopback allows only this computer; a network address is listed by name', () => {
  assert.deepEqual(portalHosts('127.0.0.1'), ['127.0.0.1', 'localhost']);
  assert.ok(portalHosts('192.168.1.20').includes('192.168.1.20'));
  assert.ok(portalHosts('0.0.0.0').some((host) => host.endsWith('.local')));
});

test('lists IPv4 addresses that other devices can use', () => {
  const face = (address, family = 'IPv4', internal = false) => ({ address, family, internal });
  const interfaces = {
    lo: [face('127.0.0.1', 'IPv4', true)],
    wifi: [face('192.168.1.20'), face('fe80::1', 'IPv6'), face('169.254.2.3')],
  };
  assert.deepEqual(lanAddresses(interfaces), ['192.168.1.20']);
});

/* init-local works on the folder above itself, so a copy is run. */
function initLocal(t, existing) {
  const dir = mkdtempSync(join(tmpdir(), 'sidewake init '));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const path of ['scripts/init-local.mjs', 'server/config/legacy.mjs', 'node_modules/dotenv'])
    cpSync(path, join(dir, path), { recursive: true });
  if (existing) writeFileSync(join(dir, '.env'), existing);
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !/^(SIDEWAKE|ETSAWAA|ALTKEEPER)_/.test(name)),
  );
  const run = () => {
    execFileSync(process.execPath, [join(dir, 'scripts/init-local.mjs')], { env, stdio: 'ignore' });
    return readFileSync(join(dir, '.env'), 'utf8');
  };
  return { run };
}

test('init:local creates a Wi-Fi setup once', (t) => {
  const { run } = initLocal(t);
  const first = run();
  const values = parse(first);
  assert.equal(values.SIDEWAKE_NETWORK, 'wifi');
  assert.match(values.SIDEWAKE_SETUP_TOKEN, /^[0-9a-f]{48}$/);
  assert.equal(run(), first);
});

test('init:local keeps earlier names and an existing VPN', (t) => {
  const master = Buffer.alloc(32, 1).toString('base64');
  const { run } = initLocal(t, `ETSAWAA_MASTER_KEY=${master}\nETSAWAA_WG_PUBLIC_KEY=k\n`);
  const values = parse(run());
  assert.equal(values.SIDEWAKE_MASTER_KEY, undefined);
  assert.equal(values.SIDEWAKE_NETWORK, 'vpn');
});

test('a taken port is noticed and a free one is found instead', async (t) => {
  const other = createServer();
  await new Promise((accept) => other.listen(0, '127.0.0.1', accept));
  t.after(() => other.close());
  const taken = other.address().port;
  assert.equal(await openPort(taken), null);
  const free = await openPort(0);
  assert.ok(free > 0 && free !== taken);
});
