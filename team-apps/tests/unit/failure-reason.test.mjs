import test from 'node:test';
import assert from 'node:assert/strict';
import { engineDetail, failureReason } from '../../server/jobs/failure-reason.mjs';

const names = { app: 'Chat', device: "Sam's iPhone" };
const appIdsLines = [
  'Signing the IPA with the configured Apple ID…',
  'Error: App signing failed: ● "Not enough available app IDs. 6 are required, but only 3 are available." ╰ vendor/isideload/src/sideload/application.rs:486',
];

test('an App ID shortage names the numbers and the way out', () => {
  const reason = failureReason({ job: { lines: appIdsLines } }, names);
  assert.equal(reason.key, 'fail.appIds');
  assert.equal(
    reason.message,
    'Chat needs 6 App IDs and the Apple account has 3. Install it without extensions.',
  );
});

test('other failures keep the explanation and add the engine reason', () => {
  const lines = [
    'Error: App signing failed: ● "The entitlement com.apple.developer.foo is not allowed." ╰ vendor/x.rs:12',
  ];
  const reason = failureReason({ job: { lines } }, names);
  assert.equal(reason.key, 'fail.signing');
  assert.match(reason.message, /^Chat could not be signed/);
  assert.match(
    reason.message,
    /Details: The entitlement com\.apple\.developer\.foo is not allowed\./,
  );
});

test('engine detail is cleaned and bounded', () => {
  assert.equal(
    engineDetail(appIdsLines),
    'Not enough available app IDs. 6 are required, but only 3 are available.',
  );
  assert.equal(engineDetail([]), '');
  assert.ok(engineDetail([`Error: ${'x'.repeat(500)}`]).length <= 300);
});

test('no log lines falls back to the general message with names', () => {
  assert.deepEqual(failureReason({ job: { lines: [] } }, names), {
    key: 'fail.general',
    message: "Chat could not be completed on Sam's iPhone. Try again.",
  });
});
