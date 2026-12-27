// A signing engine that only pretends. It serves the same loopback routes as the real one (and
// tests/helpers/fake-engine.mjs), but moves by the clock so that progress can be watched.
import { createServer } from 'node:http';

const TEAM = 'DEMOTEAM01';
const DAY = 86_400_000;
const DURATION = { check: 2000, renew: 9000, install: 25000 };
export const udidOf = (deviceId) => `00008130-${deviceId.replaceAll('-', '').slice(0, 16)}`;
export const signed = (bundle) => `${bundle}.${TEAM}`;
export const accountState = (ready) => ({
  present: ready,
  ready,
  apple_id: ready ? 'team@example.com' : null,
});

export async function startDemoEngine({ db, reachable, fail = false }) {
  const profiles = new Map();
  let failNext = fail;

  // The first time a device is asked about, its state is read from the sample data.
  function profile(deviceId) {
    let found = profiles.get(deviceId);
    if (found) return found;
    const row = db().prepare('SELECT engine_state FROM devices WHERE id=?').get(deviceId);
    const installed = db()
      .prepare(
        `SELECT installations.bundle,installations.expires_at,apps.name FROM installations
          JOIN apps ON apps.id=app_id WHERE device_id=?`,
      )
      .all(deviceId);
    found = {
      pairing_present: false,
      operation: null,
      lines: [],
      login: { phase: '', code_error: false },
      account: accountState(!!JSON.parse(row?.engine_state ?? 'null')?.account?.ready),
      apps: new Map(installed.map((i) => [i.bundle, { label: i.name, expires: i.expires_at }])),
    };
    profiles.set(deviceId, found);
    return found;
  }

  function begin(deviceId, id, kind, bundle) {
    const state = profile(deviceId);
    const failing = kind === 'install' && failNext;
    if (failing) failNext = false;
    state.operation = {
      id,
      kind,
      status: 'running',
      ok: null,
      started_at: Math.floor(Date.now() / 1000),
    };
    state.run = { from: Date.now(), bundle, failing, percent: 0 };
    state.lines = [];
  }

  function finish(state, ok) {
    Object.assign(state.operation, { status: 'completed', ok });
    const { bundle } = state.run;
    if (!ok || !bundle) return;
    const label = state.apps.get(bundle.signed)?.label ?? bundle.label;
    const expires = new Date(Date.now() + 7 * DAY + 300_000).toISOString();
    state.apps.set(bundle.signed, { label, expires });
  }

  // An install: 3 s preparing, 5 s signing, 12 s sending (0-70 %), 4 s installing (70-100 %).
  function advance(state) {
    if (state.operation?.status !== 'running') return;
    const { kind } = state.operation;
    const elapsed = Date.now() - state.run.from;
    const seconds = elapsed / 1000;
    if (kind === 'install') {
      const log = (line) => state.lines.includes(line) || state.lines.push(line);
      if (seconds >= 3) log('Signing the IPA');
      if (seconds >= 8) log('Installing the signed app');
      const percent =
        seconds < 20 ? ((seconds - 8) / 12) * 70 : 70 + Math.min(1, (seconds - 20) / 4) * 30;
      while (state.run.percent + 5 <= percent) {
        state.run.percent += 5;
        log(`Installation progress: ${state.run.percent}% (${Math.round(seconds - 8)}s)`);
      }
      if (state.run.failing && percent >= 40) {
        state.lines.push('Error: the connection to the phone timed out');
        return finish(state, false);
      }
    }
    if (elapsed >= DURATION[kind]) finish(state, true);
  }

  function view(deviceId) {
    const state = profile(deviceId);
    advance(state);
    const device = db().prepare('SELECT ios_version FROM devices WHERE id=?').get(deviceId);
    const online = reachable(deviceId);
    const apps = [...state.apps].map(([bundle, app]) => ({ bundle, ...app, members: [] }));
    return {
      product: 'Sidewake',
      contract_version: 2,
      device_profile_id: `device-${deviceId}`,
      vault_configured: true,
      busy: false,
      pairing_present: state.pairing_present,
      operation: state.operation,
      account: { ...state.account, team_id: TEAM },
      login: state.login,
      phone: {
        reachable: online,
        checked_at: Math.floor(Date.now() / 1000),
        checking: false,
        udid: online ? udidOf(deviceId) : null,
        ios_version: device?.ios_version ?? '18.3',
        error: null,
      },
      apps,
      installed_bundles: apps.map((app) => app.bundle),
      job: { lines: state.lines, waiting_for_phone: false },
    };
  }

  function overview(deviceId) {
    const apps = [...profile(deviceId).apps];
    const soon = new Date(Date.now() + 200 * DAY).toISOString();
    return {
      team: { id: TEAM, name: 'Example team', type: 'Organization', status: 'active' },
      account_kind: 'developer',
      app_ids: {
        max: null,
        available: null,
        items: apps.map(([identifier, app]) => ({
          identifier,
          name: app.label,
          expires: app.expires,
        })),
      },
      certificates: [
        { serial: '5F2A', name: 'Example team', machine_name: 'Sidewake', expires: soon },
      ],
    };
  }

  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const json = () => JSON.parse(Buffer.concat(chunks).toString() || '{}');
    const send = (value) =>
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(value));
    const deviceId = req.headers['x-altkeeper-device'].slice('device-'.length);
    const path = req.url.split('?')[0];
    if (path === '/api/team/health')
      return send({ ok: true, product: 'Sidewake', contract_version: 2 });
    if (path === '/api/team/profile') return send({ id: json().id, contract_version: 2 });
    if (path === '/api/team/state') return send(view(deviceId));
    if (path === '/api/team/account') return send(overview(deviceId));
    const state = profile(deviceId);
    if (path === '/api/team/pairing') state.pairing_present = true;
    else if (path === '/api/team/check') begin(deviceId, json().operation_id, 'check');
    else if (path === '/api/team/renew') {
      const { operation_id, bundle } = json();
      begin(deviceId, operation_id, 'renew', { signed: bundle });
    } else if (path === '/api/team/install') {
      const app = db()
        .prepare(
          `SELECT apps.bundle,apps.name FROM jobs JOIN apps ON apps.id=app_id
            WHERE device_id=? AND dispatched=1 AND status='running'`,
        )
        .get(deviceId);
      begin(deviceId, req.headers['x-sidewake-operation'], 'install', {
        signed: signed(app.bundle),
        label: app.name,
      });
    } else if (path === '/api/team/login' || path === '/api/login/resend')
      state.login = { phase: 'needs_code', code_error: false };
    else if (path === '/api/login/code') {
      const wrong = json().code === '000000';
      state.login = { phase: wrong ? 'needs_code' : '', code_error: wrong };
      if (!wrong) state.account = accountState(true);
    } else if (path === '/api/logout') state.account = accountState(false);
    send({ ok: true });
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    failNext: () => (failNext = true),
    close() {
      server.closeAllConnections();
      server.close();
    },
  };
}
