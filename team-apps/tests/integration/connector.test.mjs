// The Windows app download: the copied file, else the release.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig } from '../../server/config/config.mjs';
import { setupAdmin, startPortal } from '../helpers/portal.mjs';

const RELEASE = 'https://downloads.example.invalid/Sidewake-Connector.exe';

async function portalWith(t, files = [], env = {}) {
  const portal = await startPortal(t, { env });
  mkdirSync(portal.config.connectorDir, { recursive: true });
  for (const name of files) writeFileSync(join(portal.config.connectorDir, name), name);
  const admin = await setupAdmin(portal);
  const download = () =>
    fetch(`${portal.url}/api/downloads/connector`, {
      headers: { cookie: admin.cookie },
      redirect: 'manual',
    });
  return { portal, download };
}

test('the copied exe wins over the URL', async (t) => {
  const { download } = await portalWith(t, ['Sidewake-Connector.exe'], {
    SIDEWAKE_CONNECTOR_URL: RELEASE,
  });
  const response = await download();
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'application/octet-stream');
  assert.match(response.headers.get('content-disposition'), /filename="?Sidewake-Connector\.exe/);
  assert.equal(await response.text(), 'Sidewake-Connector.exe');
});

test('without the exe the portal redirects to the release', async (t) => {
  const { download } = await portalWith(t, [], {
    SIDEWAKE_CONNECTOR_URL: RELEASE,
  });
  const response = await download();
  assert.equal(response.status, 302);
  assert.equal(response.headers.get('location'), RELEASE);
});

test('without any setting the download is the release of this project', async (t) => {
  const { download } = await portalWith(t);
  const response = await download();
  assert.equal(response.status, 302);
  assert.match(
    response.headers.get('location'),
    /^https:\/\/github\.com\/.+\/releases\/latest\/download\/Sidewake-Connector\.exe$/,
  );
});

test('the URL must be https and nobody signed out gets it', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'sidewake-url-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const value of ['http://example.invalid/a.exe', 'not a url'])
    assert.throws(() => loadConfig({ SIDEWAKE_CONNECTOR_URL: value }, { cwd: dir }), /https/);
  const { portal } = await portalWith(t, [], { SIDEWAKE_CONNECTOR_URL: RELEASE });
  const response = await fetch(`${portal.url}/api/downloads/connector`, { redirect: 'manual' });
  assert.equal(response.status, 401);
});
