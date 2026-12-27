import test from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig } from '../../server/config/config.mjs';
import { lanAddresses } from '../../server/config/network.mjs';
import { PASSWORD, startPortal } from '../helpers/portal.mjs';

const TOKEN = 'lan-setup-token';
const env = { SIDEWAKE_LISTEN_HOST: '0.0.0.0', SIDEWAKE_SETUP_TOKEN: TOKEN };

test('listening on the network without a setup token is refused', () => {
  assert.throws(
    () => loadConfig({ SIDEWAKE_LISTEN_HOST: '0.0.0.0', SIDEWAKE_DATA_DIR: '.' }),
    /SETUP_TOKEN/,
  );
});

test('setup over the network needs the token and keeps plain HTTP working', async (t) => {
  const portal = await startPortal(t, { env });
  const client = portal.client();
  assert.equal((await client.get('/session')).body.setup_token_required, true);

  const admin = { name: 'Admin', email: 'admin@example.invalid', password: PASSWORD };
  assert.equal((await client.post('/setup', admin)).status, 403);

  const post = (origin) =>
    client.post('/setup', { ...admin, setup_token: TOKEN }, { headers: { Origin: origin } });
  assert.equal((await post('http://evil.example:5173')).body.code, 'bad_origin');
  const address = lanAddresses()[0] ?? '127.0.0.1';
  const created = await post(`http://${address}:5173`);
  assert.equal(created.status, 201, JSON.stringify(created.body));
  assert.doesNotMatch(created.headers.getSetCookie().join(), /Secure/i);
  assert.doesNotMatch(created.headers.get('content-security-policy'), /upgrade-insecure-requests/);
});

test('a loopback portal asks for no token and refuses network origins', async (t) => {
  const portal = await startPortal(t);
  const client = portal.client();
  assert.equal((await client.get('/session')).body.setup_token_required, false);
  const answer = await client.post('/login', {}, { headers: { Origin: 'http://192.0.2.1:5173' } });
  assert.equal(answer.body.code, 'bad_origin');
});
