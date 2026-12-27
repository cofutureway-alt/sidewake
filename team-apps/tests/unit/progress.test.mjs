import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createProgress,
  medianDuration,
  observe,
  RENEW_DEFAULT_MS,
  snapshot,
} from '../../server/jobs/progress.mjs';

const SIGNING = 'Signing the IPA with the configured Apple ID…';
const PACKING = 'Packing the signed app into an IPA and installing over Wi-Fi…';
const step = (percent, seconds) => `Installation progress: ${percent}% (${seconds}s)`;

test('an install walks its phases, interpolates and never goes down', () => {
  let state = createProgress({ kind: 'install', size: 70000, now: 0 });
  let last = -1;
  const read = (at) => {
    const value = snapshot(state, at);
    assert.ok(value.percent >= last, `${value.percent} after ${last}`);
    last = value.percent;
    return value;
  };
  const lines = [];
  const see = (at, ...added) => {
    lines.push(...added);
    state = observe(state, { execute: true, lines }, at);
  };

  assert.deepEqual(
    [read(0).phase, read(0).percent, read(0).bytes_sent, read(0).bytes_total],
    ['preparing', 0, 0, 70000],
  );
  assert.ok(read(60000).percent <= 4);
  see(60000, SIGNING);
  let value = read(70000);
  assert.equal(value.phase, 'signing');
  assert.ok(value.percent > 4 && value.percent < 22);
  assert.equal(value.estimated, true);
  assert.ok(read(10 ** 7).percent < 22);

  see(10 ** 7, PACKING);
  value = read(10 ** 7);
  assert.deepEqual([value.phase, value.percent, value.estimated], ['sending', 22, true]);
  see(10 ** 7 + 1000, step(10, 2));
  value = read(10 ** 7 + 1000);
  assert.equal(value.estimated, false);
  assert.equal(value.eta_seconds, null, 'one point is not a speed');
  assert.equal(value.bytes_sent, 10000);

  see(10 ** 7 + 5000, step(20, 6));
  value = read(10 ** 7 + 5000);
  assert.equal(value.eta_seconds, 32, '80 percent left at 2.5 percent per second');
  assert.equal(value.bytes_sent, 20000);
  value = read(10 ** 7 + 7000);
  assert.equal(value.bytes_sent, 25000);
  value = read(10 ** 7 + 600000);
  assert.ok(value.bytes_sent < 30000, 'never past the next step');

  see(10 ** 7 + 700000, step(70, 30), step(80, 40));
  value = read(10 ** 7 + 700000);
  assert.equal(value.phase, 'installing');
  assert.equal(value.percent, 87);
  assert.equal(value.bytes_sent, 70000);
  see(10 ** 7 + 800000, step(100, 60));
  value = read(10 ** 7 + 800000);
  assert.equal(value.phase, 'checking');
  assert.ok(value.percent >= 97 && value.percent <= 99);
  assert.ok(read(10 ** 8).percent <= 99, '100 belongs to success alone');
});

test('a renewal eases over the usual duration and has no byte counts', () => {
  let state = createProgress({ kind: 'renew', renewMs: 20000, now: 0 });
  assert.ok(snapshot(state, 100000).percent <= 10);
  state = observe(state, { execute: true }, 100000);
  const early = snapshot(state, 100000);
  const late = snapshot(state, 120000);
  assert.deepEqual([early.phase, early.percent, early.estimated], ['renewing', 10, true]);
  assert.ok(late.percent > 70 && late.percent < 90);
  assert.deepEqual([late.bytes_sent, late.bytes_total, late.eta_seconds], [null, null, null]);
});

test('the renewal duration is the median of earlier ones', () => {
  assert.equal(medianDuration([]), RENEW_DEFAULT_MS);
  assert.equal(medianDuration([30000, 10000, 90000]), 30000);
  assert.equal(medianDuration([10000, 20000]), 15000);
});
