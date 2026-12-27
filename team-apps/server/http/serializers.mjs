/* Turns database rows into the types of docs/api.md. */
import { parseJson } from '../lib/util.mjs';

export const user = (row) =>
  row
    ? {
        id: row.id,
        name: row.name,
        email: row.email,
        role: row.role === 'admin' ? 'admin' : 'member',
        disabled: !!row.disabled,
      }
    : null;

export const iconUrl = (app) =>
  app.icon_file
    ? `/api/apps/${app.id}/icon?v=${encodeURIComponent(app.updated_at || app.created_at)}`
    : null;

export const version = (row, latestId) => ({
  id: row.id,
  version: row.version ?? '',
  build: row.build ?? null,
  size: row.size ?? null,
  min_ios: row.min_ios ?? null,
  extensions: parseJson(row.extensions, []),
  notes: row.notes ?? '',
  published: !!row.published,
  is_latest: row.id === latestId,
  created_at: row.created_at,
});

export function app(row, versions, latest) {
  return {
    id: row.id,
    name: row.name,
    subtitle: row.subtitle,
    description: row.description,
    category: row.category,
    bundle: row.bundle,
    published: !!row.published,
    featured: !!row.featured,
    icon_url: iconUrl(row),
    latest: latest ? version(latest, latest.id) : null,
    versions: versions.map((item) => version(item, latest?.id)),
    created_at: row.created_at,
    updated_at: row.updated_at || row.created_at,
  };
}

export const notification = (row) => ({
  id: row.id,
  title: row.title,
  detail: row.detail,
  read: !!row.read_at,
  created_at: row.created_at,
  device_id: row.device_id ?? null,
  app_id: row.app_id ?? null,
});

export const settings = (data) => {
  const stored = parseJson(data, {});
  return {
    email_notifications: stored.emailNotifications !== false,
    renewal_reminder: stored.renewalReminder !== false,
  };
};
