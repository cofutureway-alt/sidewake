/* Apple account overviews, kept in memory because asking Apple is slow. */
const TTL_MS = 10 * 60 * 1000;

/* Fixed limits per account kind; null means Apple sets no fixed limit. */
export function deviceLimits(kind, appIdsMax) {
  if (kind === 'free') return { installed_apps: 3, app_ids: appIdsMax ?? null, certificates: 2 };
  return { installed_apps: null, app_ids: null, certificates: null };
}

export function appleAccount(overview, fetchedAt = new Date().toISOString()) {
  const kind = overview.account_kind === 'free' ? 'free' : 'developer';
  const appIds = overview.app_ids ?? {};
  return {
    team: {
      id: overview.team?.id ?? '',
      name: overview.team?.name ?? null,
      type: overview.team?.type ?? null,
      status: overview.team?.status ?? null,
    },
    kind,
    app_ids: {
      max: appIds.max ?? null,
      available: appIds.available ?? null,
      items: (appIds.items ?? []).map((item) => ({
        identifier: item.identifier,
        name: item.name,
        expires_at: item.expires ?? null,
      })),
    },
    certificates: (overview.certificates ?? []).map((item) => ({
      serial: item.serial ?? null,
      name: item.name ?? null,
      machine_name: item.machine_name ?? null,
      expires_at: item.expires ?? null,
    })),
    limits: deviceLimits(kind, appIds.max ?? null),
    fetched_at: fetchedAt,
  };
}

export function createAccountCache({ now = Date.now } = {}) {
  const entries = new Map();
  return {
    get(deviceId) {
      const entry = entries.get(deviceId);
      return entry && now() - entry.at < TTL_MS ? entry.data : null;
    },
    set(deviceId, data) {
      entries.set(deviceId, { at: now(), data });
    },
    drop(deviceId) {
      entries.delete(deviceId);
    },
  };
}
