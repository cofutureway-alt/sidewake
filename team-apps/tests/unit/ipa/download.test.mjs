import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { downloadTo, progressReporter } from '../../../server/ipa/download.mjs';
import { isPublicAddress } from '../../../server/ipa/addresses.mjs';
import { serve, temporary } from './support.mjs';

const zip = Buffer.concat([Buffer.from('PK\u0003\u0004'), randomBytes(2000)]);
const REFUSED = /private or local network/;

async function attempt(t, url, options = {}) {
  const dir = temporary(t);
  const path = dir.path('target.ipa');
  try {
    return { result: await downloadTo(url, path, options), path };
  } catch (error) {
    assert.equal(existsSync(path), false, 'no file is left behind');
    assert.equal(existsSync(`${path}.part`), false, 'no partial file is left behind');
    throw error;
  }
}

test('classifies addresses', () => {
  for (const address of [
    '127.0.0.1',
    '10.1.2.3',
    '172.31.0.1',
    '192.168.1.1',
    '169.254.169.254',
    '100.64.0.1',
    '0.0.0.0',
    '224.0.0.1',
    '255.255.255.255',
    '198.18.0.1',
    '::1',
    '::',
    'fe80::1%12',
    'fc00::1',
    'fd12::1',
    'ff02::1',
    '::ffff:127.0.0.1',
    '::ffff:a00:1',
    '::7f00:1',
    '64:ff9b::7f00:1',
    '64:ff9b::192.168.0.1',
    '64:ff9b:1::1',
    '2002:7f00:1::1',
    '2002:c0a8:101::1',
    '2001::1',
    '2001:db8::1',
    'not-an-address',
  ])
    assert.equal(isPublicAddress(address), false, address);
  for (const address of ['8.8.8.8', '93.184.216.34', '2606:4700::1111', '64:ff9b::808:808'])
    assert.equal(isPublicAddress(address), true, address);
});

test('refuses literal private addresses in every spelling', async (t) => {
  for (const host of [
    '127.0.0.1',
    '2130706433',
    '0x7f.0.0.1',
    '0177.0.0.1',
    '127.1',
    '[::1]',
    '[::ffff:192.168.0.1]',
    'localhost',
  ])
    await assert.rejects(attempt(t, `http://${host}:1/a.ipa`), { message: REFUSED }, host);
});

test('refuses a name when any of its addresses is private', async (t) => {
  const resolve = async () => [
    { address: '93.184.216.34', family: 4 },
    { address: '10.0.0.5', family: 4 },
  ];
  await assert.rejects(attempt(t, 'http://files.example/a.ipa', { resolve }), { message: REFUSED });
  await assert.rejects(attempt(t, 'http://gone.example/a.ipa', { resolve: async () => [] }), {
    message: /could not be found/,
  });
});

test('checks every redirect', async (t) => {
  let hits = 0;
  const origin = await serve(t, (req, res) => {
    hits += 1;
    const next = req.url === '/a' ? `${origin}/b` : 'http://192.168.0.1/a.ipa';
    res.writeHead(302, { location: next }).end();
  });
  // Only the test server counts as public, so the second redirect must be refused.
  const isPublic = (address) => address === '127.0.0.1';
  await assert.rejects(attempt(t, `${origin}/a`, { isPublic }), { message: REFUSED });
  assert.equal(hits, 2);
});

test('connects only to the address that was checked', async (t) => {
  let hits = 0;
  const origin = await serve(t, (req, res) => {
    hits += 1;
    assert.equal(req.headers['user-agent'], 'Sidewake');
    assert.equal(req.headers['accept-encoding'], 'identity');
    assert.equal(req.headers.authorization, undefined);
    res.end(zip);
  });
  const url = `http://pinned.example:${new URL(origin).port}/a.ipa`;
  const resolve = async () => [{ address: '127.0.0.1', family: 4 }];
  await attempt(t, url, { allowPrivate: true, resolve });
  assert.equal(hits, 1);
});

test('follows redirects and reports the file name and progress', async (t) => {
  const origin = await serve(t, (req, res) => {
    if (req.url === '/start') return res.writeHead(302, { location: '/file' }).end();
    res.writeHead(200, {
      'content-length': zip.length,
      'content-disposition': "attachment; filename*=UTF-8''Team%20App.ipa",
    });
    res.end(zip);
  });
  const seen = [];
  const { result, path } = await attempt(t, `${origin}/start`, {
    allowPrivate: true,
    onProgress: (value) => seen.push(value),
  });
  assert.deepEqual(result, { bytes: zip.length, total: zip.length, fileName: 'Team App.ipa' });
  assert.deepEqual(readFileSync(path), zip);
  assert.equal(seen[0].total, zip.length);
});

test('reports at most five times a second with a speed', () => {
  let time = 1000;
  const seen = [];
  const report = progressReporter(
    (value) => seen.push({ ...value, at: time }),
    null,
    'a.ipa',
    () => time,
  );
  for (let bytes = 0; bytes <= 40_000; bytes += 1000, time += 25) report(bytes);
  assert.deepEqual(
    seen.map((value) => value.at),
    [1000, 1200, 1400, 1600, 1800, 2000],
  );
  assert.equal(seen[0].bytesPerSecond, null);
  assert.equal(seen.at(-1).bytesPerSecond, 40_000);
});

test('explains web pages, status codes and limits', async (t) => {
  const origin = await serve(t, (req, res) => {
    const [, kind, value] = req.url.split('/');
    if (kind === 'status') return res.writeHead(Number(value)).end();
    if (kind === 'html') return res.writeHead(200, { 'content-type': 'text/html' }).end(zip);
    if (kind === 'sneaky') return res.end('<!doctype html><p>sign in</p>');
    if (kind === 'empty') return res.end();
    if (kind === 'loop') return res.writeHead(302, { location: '/loop' }).end();
    if (kind === 'gzip') return res.writeHead(200, { 'content-encoding': 'gzip' }).end(zip);
    if (kind === 'declared') return res.writeHead(200, { 'content-length': 5000 }).end(zip);
    res.write(zip);
    res.end(zip);
  });
  for (const [path, message] of [
    ['status/401', /refused access/],
    ['status/403', /refused access/],
    ['status/404', /no file/],
    ['status/500', /has a problem/],
    ['html', /web page/],
    ['sneaky', /web page/],
    ['empty', /web page/],
    ['loop', /too many times/],
    ['gzip', /compressed/],
  ])
    await assert.rejects(
      attempt(t, `${origin}/${path}`, { allowPrivate: true }),
      { message },
      path,
    );
  for (const path of ['declared', 'streamed'])
    await assert.rejects(
      attempt(t, `${origin}/${path}`, { allowPrivate: true, maxBytes: 3000 }),
      { message: /larger than/ },
      path,
    );
});

test('a body shorter than announced fails', async (t) => {
  const origin = await serve(t, (req, res) => {
    res.writeHead(200, { 'content-length': zip.length + 500 });
    res.write(zip, () => res.socket.end());
  });
  await assert.rejects(attempt(t, `${origin}/a`, { allowPrivate: true }), {
    message: /before the whole file/,
  });
});

test('stops on a stall, a time limit and an abort', async (t) => {
  const origin = await serve(t, (req, res) => {
    res.writeHead(200);
    res.write(zip);
  });
  await assert.rejects(attempt(t, `${origin}/a`, { allowPrivate: true, stallMs: 100 }), {
    message: /stopped sending/,
  });
  await assert.rejects(attempt(t, `${origin}/a`, { allowPrivate: true, timeoutMs: 100 }), {
    message: /too long/,
  });
  const controller = new AbortController();
  setTimeout(() => controller.abort(new Error('removed')), 100);
  await assert.rejects(
    attempt(t, `${origin}/a`, { allowPrivate: true, signal: controller.signal }),
    { message: 'removed' },
  );
});
