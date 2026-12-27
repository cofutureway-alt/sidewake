// A stand-in for the signing engine: the same loopback routes, with results set by the test.
import { createServer } from 'node:http';

export async function startFakeEngine(t, { product = 'Sidewake' } = {}) {
  const profiles = new Map();
  const engine = {
    product,
    vault: true,
    busy: false,
    calls: [],
    profile(id) {
      if (!profiles.has(id))
        profiles.set(id, {
          pairing_present: false,
          operation: null,
          account: {
            present: true,
            ready: true,
            apple_id: 'team@example.invalid',
            team_id: 'TEAM123456',
          },
          login: { phase: '', code_error: null },
          phone: {
            reachable: true,
            checked_at: Math.floor(Date.now() / 1000),
            checking: false,
            udid: `udid-${id}`,
            ios_version: '18.2',
            error: null,
          },
          apps: [],
          installed_bundles: [],
          job: { lines: [], waiting_for_phone: false },
          overview: null,
        });
      return profiles.get(id);
    },
    log(id, ...lines) {
      engine.profile(id).job.lines.push(...lines);
    },
    finish(id, { ok = true, bundle, days = 7, expires } = {}) {
      const state = engine.profile(id);
      Object.assign(state.operation, { status: 'completed', ok });
      state.phone.checked_at = Math.floor(Date.now() / 1000);
      if (!bundle) return;
      const signed = `${bundle}.TEAM123456`;
      const until = expires ?? new Date(Date.now() + days * 86400000).toISOString();
      state.apps = [{ bundle: signed, label: 'Signed app', expires: until, members: [] }];
      state.installed_bundles = [signed];
    },
  };
  const start = (state, id, kind) => {
    state.operation = {
      id,
      kind,
      status: 'running',
      ok: null,
      started_at: Math.floor(Date.now() / 1000),
    };
    state.job = { lines: [], waiting_for_phone: false };
  };

  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const raw = Buffer.concat(chunks);
    const json = () => JSON.parse(raw.toString() || '{}');
    const send = (status, value) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(value));
    };
    const id = req.headers['x-altkeeper-device'];
    const path = req.url.split('?')[0];
    engine.calls.push({ path, headers: req.headers, size: raw.length });
    if (path === '/api/team/health')
      return send(200, { ok: true, product: engine.product, contract_version: 2 });
    if (path === '/api/team/profile') return send(200, { id: json().id, contract_version: 2 });
    const state = engine.profile(id);
    if (path === '/api/team/state')
      return send(200, {
        ...state,
        product: engine.product,
        contract_version: 2,
        device_profile_id: id,
        vault_configured: engine.vault,
        busy: engine.busy,
      });
    if (path === '/api/team/pairing') state.pairing_present = true;
    else if (path === '/api/team/check') start(state, json().operation_id, 'check');
    else if (path === '/api/team/install')
      start(state, req.headers['x-sidewake-operation'], 'install');
    else if (path === '/api/team/renew') start(state, json().operation_id, 'renew');
    else if (path === '/api/team/login') state.login = { phase: 'needs_code', code_error: null };
    else if (path === '/api/login/code') state.login = { phase: 'done', code_error: null };
    else if (path === '/api/logout') state.account = { present: false, ready: false };
    else if (path === '/api/team/account')
      return send(200, {
        team: { id: 'TEAM123456', name: 'Example team', type: 'Individual', status: 'active' },
        account_kind: 'free',
        app_ids: {
          max: 10,
          available: 7,
          items: [{ identifier: 'com.a', name: 'a', expires: null }],
        },
        certificates: [{ serial: '1', name: 'dev', machine_name: null, expires: null }],
      });
    send(200, { ok: true });
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  engine.url = `http://127.0.0.1:${server.address().port}`;
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return engine;
}
