/* The signing engine: a separate process on this machine, one profile per device. */
import { openAsBlob } from 'node:fs';
import { ENGINE_PRODUCTS, ENGINE_USER, engineHeaders } from '../config/legacy.mjs';
import { HttpError } from '../lib/http-error.mjs';
import { say } from '../messages/index.mjs';

export const NO_DEVICE_PROFILE = 'device-00000000-0000-4000-8000-000000000000';

/* `engineStatus` is what the engine answered; the API status is one the portal can use. */
export class EngineError extends HttpError {
  constructor(engineStatus, reason) {
    const [status, code, key] = {
      busy: [409, 'engine_busy', 'error.engineBusy'],
      rejected: [400, 'engine_rejected', 'error.engineRejected'],
      version: [503, 'engine_version', 'error.engineVersion'],
      offline: [503, 'engine_offline', 'error.engineOffline'],
    }[reason];
    super(status, code, say(key));
    this.engineStatus = engineStatus;
  }
}

export function compatible(payload) {
  return ENGINE_PRODUCTS.includes(payload?.product) && payload?.contract_version === 2;
}

export class EngineClient {
  constructor({ url, pin, profileId, fetcher = fetch }) {
    const endpoint = new URL(url);
    if (
      !['127.0.0.1', 'localhost', '[::1]'].includes(endpoint.hostname) ||
      endpoint.protocol !== 'http:' ||
      endpoint.username ||
      endpoint.password ||
      endpoint.pathname !== '/' ||
      endpoint.search ||
      endpoint.hash
    )
      throw new Error('Engine must be an internal loopback HTTP endpoint');
    if (!pin || !/^device-[a-f0-9-]{36}$/.test(profileId))
      throw new Error('Engine credentials and an explicit profile are required');
    this.base = endpoint.origin;
    this.profileId = profileId;
    this.fetcher = fetcher;
    this.headers = {
      Authorization: `Basic ${Buffer.from(`${ENGINE_USER}:${pin}`).toString('base64')}`,
      'X-Requested-With': 'altkeeper',
      'X-AltKeeper-Device': profileId,
    };
  }

  async request(path, { method = 'GET', body, headers = {}, timeout = 15000 } = {}) {
    const form = body instanceof FormData;
    let response;
    try {
      response = await this.fetcher(`${this.base}${path}`, {
        method,
        headers: {
          ...this.headers,
          ...(body && !form ? { 'Content-Type': 'application/json' } : {}),
          ...headers,
        },
        body: form ? body : body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(timeout),
        redirect: 'error',
      });
    } catch {
      throw new EngineError(503, 'offline');
    }
    if (!response.ok) {
      const reason =
        response.status === 409 ? 'busy' : response.status === 400 ? 'rejected' : 'offline';
      throw new EngineError(response.status, reason);
    }
    return response.json();
  }

  health() {
    return this.request('/api/team/health');
  }
  ensure(name) {
    return this.request('/api/team/profile', {
      method: 'POST',
      body: { id: this.profileId, name },
    });
  }
  async state() {
    const state = await this.request('/api/team/state');
    if (!compatible(state) || state.device_profile_id !== this.profileId)
      throw new EngineError(502, 'version');
    return state;
  }
  importPairing(bytes, addresses) {
    return this.request('/api/team/pairing', {
      method: 'POST',
      body: { pairing_base64: bytes.toString('base64'), addresses },
    });
  }
  check(id) {
    return this.request('/api/team/check', { method: 'POST', body: { operation_id: id } });
  }
  login(id, appleId, password) {
    return this.request('/api/team/login', {
      method: 'POST',
      body: { operation_id: id, apple_id: appleId, password },
    });
  }
  code(code) {
    return this.request('/api/login/code', { method: 'POST', body: { code } });
  }
  resend() {
    return this.request('/api/login/resend', { method: 'POST', body: {} });
  }
  logout() {
    return this.request('/api/logout', { method: 'POST', body: {} });
  }
  revoke() {
    return this.request('/api/team/revoke', { method: 'POST', body: {} });
  }
  accountOverview() {
    // The engine opens a fresh Apple session; listing App IDs and certificates takes a while.
    return this.request('/api/team/account', { timeout: 120000 });
  }
  async install(id, path, { withoutExtensions = false } = {}) {
    const form = new FormData();
    form.set('ipa', await openAsBlob(path), 'company.ipa');
    return this.request('/api/team/install', {
      method: 'POST',
      body: form,
      // "none" asks the engine to sign the main app only: one App ID instead of 1 + extensions.
      headers: {
        ...engineHeaders('Operation', id),
        ...engineHeaders('Extensions', withoutExtensions ? 'none' : 'all'),
      },
      timeout: 180000,
    });
  }
  renew(id, bundle) {
    return this.request('/api/team/renew', { method: 'POST', body: { operation_id: id, bundle } });
  }
}

export function createEngine({ url, pin }, fetcher) {
  const configured = !!url && !!pin;
  const forDevice = (device) =>
    new EngineClient({ url, pin, profileId: device.engine_profile, fetcher });
  // A wrong address fails at startup rather than at the first request.
  if (configured) forDevice({ engine_profile: NO_DEVICE_PROFILE });
  return { configured, forDevice };
}
