# Sidewake portal API

This file is the contract between `web/` and `server/`. Change it first, then change the code.

All routes start with `/api`. Responses are JSON unless a route says otherwise. Every message is English and is written for the person using the portal: it names the device or app, says what happened and what to do next.

## Conventions

- Session: HttpOnly cookie `sidewake`, 7 days, `SameSite=Strict`, `Secure` in production.
- Every request that is not GET or HEAD needs the header `X-Sidewake-Client: web`. A present `Origin` must be allowed.
- Errors: `{ "error": "Sentence for the user.", "code": "short_code" }` with status 400 (input), 401 (session), 403 (role), 404 (not found or not yours), 409 (state conflict), 413 (too large), 429 (too many attempts), 503 (service not configured).
- Times are ISO 8601 strings. Sizes are bytes. Ids are UUIDs. Booleans are real JSON booleans, never 0 or 1.
- Unknown values are `null`. The server never invents a version, a date or a size.

## Types

```ts
type User = { id: string; name: string; email: string; role: 'admin' | 'member'; disabled: boolean };

type Version = {
  id: string; version: string; build: string | null; size: number | null; min_ios: string | null;
  extensions: string[];            // display names of bundled app extensions
  notes: string;                   // what changed, may be empty
  published: boolean; is_latest: boolean; created_at: string;
};

type App = {
  id: string; name: string; subtitle: string; description: string;
  category: 'Productivity' | 'People' | 'Communication' | 'Tools';
  bundle: string; published: boolean; featured: boolean;
  icon_url: string | null;         // carries a cache key: /api/apps/:id/icon?v=...
  latest: Version | null;
  versions: Version[];             // newest first; members only get published versions
  created_at: string; updated_at: string;
};

type Device = {
  id: string; name: string; created_at: string;
  ios_version: string | null;
  online: boolean;                 // VPN handshake in the last 3 minutes, or a check that reached the phone in the last 3 minutes
  last_seen_at: string | null;
  checked_at: string | null;
  last_error: string | null;
  setup: { pairing: boolean; network: boolean; account: boolean; check: boolean };
  ready: boolean;                  // all four setup steps are done
};

type Installation = {
  device_id: string; app_id: string; version_id: string | null; version: string;
  installed_at: string | null; verified_at: string; expires_at: string;
  auto_renew: boolean;
  update_available: boolean;       // the app's latest published version is newer than this one
};

type Job = {
  id: string; kind: 'install' | 'renew' | 'check';
  status: 'waiting' | 'running' | 'succeeded' | 'failed' | 'needs_review' | 'cancelled';
  phase: 'waiting' | 'preparing' | 'signing' | 'sending' | 'installing' | 'renewing' | 'checking' | 'done';
  waiting_for: null | 'queue' | 'phone' | 'pairing' | 'network' | 'account' | 'code' | 'service';
  device: { id: string; name: string };
  app: { id: string; name: string; icon_url: string | null } | null;
  version: { id: string | null; version: string } | null;
  from_version: string | null;     // version that was installed when the job was created
  message: string;                 // one plain sentence about the current state
  progress: {
    percent: number;               // 0 to 100 for the whole job, never goes down
    estimated: boolean;            // true while no measured transfer exists for this phase
    bytes_sent: number | null; bytes_total: number | null;
    eta_seconds: number | null;    // null until there is enough data
  } | null;                        // null when the job is waiting or finished
  without_extensions: boolean;
  created_at: string; updated_at: string; finished_at: string | null;
  can_cancel: boolean; can_retry: boolean;
};

type Notification = { id: string; title: string; detail: string; read: boolean; created_at: string; device_id: string | null; app_id: string | null };

type Service = {
  signing: { online: boolean; configured: boolean; message: string };
  network: { mode: 'vpn' | 'wifi'; online: boolean; configured: boolean };
  mail: { configured: boolean };
};

type Import = {
  id: string; source: 'link' | 'file'; file_name: string;
  phase: 'receiving' | 'reading' | 'ready' | 'failed';
  bytes: number; total: number | null;   // total is null when the remote server gives no length
  bytes_per_second: number | null;
  error: string | null;
  auto_publish: boolean;
  metadata: { name: string; bundle: string; version: string; build: string | null; min_ios: string | null;
              extensions: string[]; size: number; developer: string | null; category: App['category'];
              icon_url: string | null } | null;       // present when phase is ready
  match: { app_id: string; name: string; latest_version: string | null; same_version: boolean } | null;
  created_at: string;
};
```

## Session and account

| Request | Purpose |
| --- | --- |
| `GET /session` | `{ user: User \| null, setup_required, setup_token_required }` |
| `POST /setup` | First administrator. `{ name, email, password, setup_token? }` → `{ user }` |
| `POST /login`, `POST /logout` | `{ email, password }` → `{ user }`; logout → `{ ok: true }` |
| `POST /account/password` | `{ current_password, password }`. Ends every session, including this one |
| `POST /account/reset` | `{ token, password }` from a one-time link |
| `PUT /settings` | `{ email_notifications, renewal_reminder }` |

Passwords need 12 to 128 characters.

Setup, sign-in, reset, password change and Apple sign-in answer 429 after 20 attempts in 15 minutes from one address for one account. Without a session, one address also gets at most 100 attempts per route.

## Everything the signed-in person sees

| Request | Purpose |
| --- | --- |
| `GET /state` | `{ user, service, apps: App[], devices: Device[], installations: Installation[], jobs: Job[], notifications: Notification[], unread: number, settings: { email_notifications, renewal_reminder } }`. `apps` holds published apps. `jobs` holds every active job plus the last 40 finished ones, newest first |
| `GET /progress` | `{ jobs: Job[], imports: Import[] }`. Active jobs plus jobs that finished in the last 60 seconds; imports only for an administrator. Cheap enough to poll every second |
| `GET /apps/:id/icon` | PNG, cached privately. A member cannot read the icon of a hidden app |
| `POST /notifications/read` | `{ ids?: string[] }`, everything when `ids` is missing |

## Installing, updating and renewing

| Request | Purpose |
| --- | --- |
| `POST /jobs` | `{ kind: 'install', device_id, app_id, version_id?, without_extensions? }` or `{ kind: 'renew', device_id, app_id }` → 202 `{ job: Job }` |
| `POST /jobs/:id/cancel` | Only before the phone starts receiving the app |
| `POST /jobs/:id/retry` | `{ reviewed?: true }`. Keeps the version and `without_extensions` of the original. `needs_review` needs `reviewed: true`. 409 `another_version` while another version of that app is being installed on the device |
| `PATCH /installations/:device_id/:app_id` | `{ auto_renew }` |

Rules:

- One request touches one app on one device. There is no request that updates or renews several apps. `app_id` is required for both kinds.
- An install without `version_id` uses the latest published version. A member can only install published versions of published apps. Older versions are allowed.
- A second request for the same device, app and kind while one is active returns the active job, unless it names another version: then 409.

## Devices

Only the owner of a device can use these routes.

| Request | Purpose |
| --- | --- |
| `POST /devices` | `{ name }` → 201 `{ device }`. At most 10 per person |
| `PATCH /devices/:id` | `{ name }` |
| `DELETE /devices/:id` | Unpairs the device and removes its secrets |
| `GET /devices/:id` | `DeviceDetail`, see below |
| `GET /devices/:id/account?refresh=1` | `AppleAccount`, see below. Cached for 10 minutes, dropped when the Apple account changes |
| `POST /devices/:id/check` | Queues a connection check → 202 `{ job }` |
| `POST /devices/:id/pairing-session` | `{ id, token, expires_at }`, valid for 10 minutes |
| `GET /devices/:id/pairing-session/:session` | `{ used, expired }` |
| `POST /devices/:id/apple/login` | `{ apple_id, password }` → 202. The password is passed on and never stored by the portal |
| `POST /devices/:id/apple/code` | `{ code }`, six digits |
| `POST /devices/:id/apple/resend`, `POST /devices/:id/apple/logout` | |
| `POST /devices/:id/network` | Creates the VPN profile. Repeating it changes nothing |
| `GET /devices/:id/network/profile` | The `.conf` file as a download |
| `GET /devices/:id/network/qr` | SVG QR code of the same profile |
| `GET /devices/:id/network/settings` | `{ settings: TunnelSetting[] }`, the values of the profile for typing them by hand |
| `GET /downloads/connector` | `Sidewake-Connector.exe`, the Windows app; 302 to `SIDEWAKE_CONNECTOR_URL`, by default the latest release, when the file is not on the server |

### Network modes

`SIDEWAKE_NETWORK` picks how the server reaches the phones.

- `vpn`: every phone gets an AmneziaWG profile. For a server that is not in the same place as the phones.
- `wifi`: no VPN. The engine finds each phone on the local network. For a computer at home or in the office.

In `wifi` mode `configured` and `provisioned` are true, `connected` is true while the phone has answered in the last 3 minutes, `handshake_at` is the last time it answered, `address` is null, and the network step of the setup is done after the phone has answered once without the cable. The profile, QR and settings routes answer 409 `no_vpn`.

### Following the setup from the Windows app

The Windows app has no cookie. It uses the pairing session, with the header `X-Pairing-Token`, and only ever sees the one device that session belongs to. Uploading the pairing file uses the upload up, and keeps the session open for reading for 60 more minutes, so the app can stay with the person until the phone is connected.

| Request | Purpose |
| --- | --- |
| `GET /pairing/:session` | `Follow`, polled every 2 seconds |
| `POST /pairing/:session/upload` | Multipart field `pairing` → `{ ok: true }`. Creates the VPN profile as well in `vpn` mode |
| `POST /pairing/:session/check` | Starts a connection check, or joins the one that is running → 202 `{ ok: true }` |

A wrong token gives 401 `pairing_token`, a session that ended gives 410 `pairing_expired`.

```ts
type TunnelSetting = { group: 'Interface' | 'Peer'; name: string; value: string };   // names as AmneziaWG shows them

type Follow = {
  device: string;                  // its name
  expires_at: string;
  paired: boolean;
  network: {
    mode: 'vpn' | 'wifi'; configured: boolean; connected: boolean;
    tunnel: string | null;         // name to give the tunnel, for example "Sidewake"
    qr: string[] | null;           // rows of '0' and '1', without a quiet zone
    profile: string | null;        // text of the .conf file
    settings: TunnelSetting[];
  };
  check: { status: 'idle' | 'running' | 'failed' | 'done'; message: string };
  account_ready: boolean;
  setup_path: string;              // where to go on in the browser
};

type DeviceDetail = {
  device: Device;
  pairing: { done: boolean };
  network: { mode: 'vpn' | 'wifi'; configured: boolean; provisioned: boolean; applied: boolean; connected: boolean;
             handshake_at: string | null; address: string | null; received: number; sent: number };
  account: { ready: boolean; apple_id: string | null; phase: 'idle' | 'working' | 'needs_code' | 'failed'; code_error: boolean;
             error: string | null };
  phone: { reachable: boolean | null; checking: boolean; checked_at: string | null; error: string | null; ios_version: string | null };
  apps: { bundle: string; name: string; version: string | null; expires_at: string; app_id: string | null; icon_url: string | null;
          extensions: { bundle: string; name: string; expires_at: string }[] }[];   // everything signed by this account on the phone
};

type AppleAccount = {
  team: { id: string; name: string | null; type: string | null; status: string | null };
  kind: 'free' | 'developer';
  app_ids: { max: number | null; available: number | null; items: { identifier: string; name: string; expires_at: string | null }[] };
  certificates: { serial: string | null; name: string | null; machine_name: string | null; expires_at: string | null }[];
  limits: { installed_apps: number | null; app_ids: number | null; certificates: number | null };
  fetched_at: string;
};
```

## Library (administrator)

An app always enters the library through an import, whether it comes from a link or from the computer. The import reads the name, version, build, bundle id, minimum iOS, extensions and icon out of the IPA. Nothing has to be typed.

| Request | Purpose |
| --- | --- |
| `POST /admin/imports` | From a link: `{ url, auto_publish? }`. From the computer: `{ file_name, size, auto_publish? }`. → 201 `{ import: Import }` |
| `PUT /admin/imports/:id/chunks?offset=N` | Raw body (`application/octet-stream`), at most 8 MiB, in order. A chunk that was already stored is accepted again. Returns `{ import }` |
| `GET /admin/imports`, `GET /admin/imports/:id` | `{ imports }`, `{ import }` |
| `GET /admin/imports/:id/icon` | PNG read from the IPA |
| `DELETE /admin/imports/:id` | Stops the download and removes the file. An `auto_publish` import that is still being read is not published |
| `POST /admin/imports/:id/publish` | See below → 201 `{ app: App, version_id }` |
| `GET /admin/apps` | `{ apps: App[] }` including hidden apps and hidden versions |
| `PATCH /admin/apps/:id` | Any of `{ name, subtitle, description, category, published, featured, latest_version_id }` → `{ app }` |
| `DELETE /admin/apps/:id` | Removes the app and its files from the library. Installed copies stay on the phones. 409 while a job for it is active |
| `PATCH /admin/apps/:id/versions/:version_id` | `{ notes?, published? }` → `{ app }` |
| `DELETE /admin/apps/:id/versions/:version_id` | → `{ app }`. 409 for the only version or while a job uses it |
| `PUT /admin/apps/:id/icon` | Multipart field `icon` (PNG, JPEG or WebP, up to 5 MB) → `{ app }` |
| `DELETE /admin/apps/:id/icon` | Goes back to the icon inside the latest IPA → `{ app }` |

`publish` body: `{ app_id?, name?, subtitle?, description?, category?, notes?, published?, featured?, make_latest? }`. Every field is optional:

- With `app_id`, the file becomes a new version of that app; the bundle ids must match (409 otherwise).
- Without `app_id`, it becomes a new app. 409 with code `bundle_exists` when the library already has that bundle id.
- Missing values come from the IPA. `published` and `make_latest` default to true.
- Publishing a version never removes older ones and never touches a phone.

`auto_publish: true` publishes as soon as the file has been read: as a new version when the bundle id is already in the library, otherwise as a new app.

Links:

- `http` and `https` only, at most 5 redirects, at most 1 GiB, and at most 30 minutes.
- Addresses that resolve to private, loopback, link-local or reserved ranges are refused, on every redirect and on the address that is really connected to. `SIDEWAKE_ALLOW_PRIVATE_LINKS=1` allows them for a home network.
- Share links of Dropbox, Google Drive and GitHub are turned into direct links.
- A link that answers with a web page fails with a message that says so.
- Only the host name of a link is stored after the download, because links can contain tokens.

## Team (administrator)

| Request | Purpose |
| --- | --- |
| `GET /team` | `{ members: (User & { devices: number })[] }` |
| `POST /team` | `{ name, email, password }` → 201 `{ member }` |
| `PATCH /team/:id/access` | `{ disabled }` |
| `POST /team/:id/reset-link` | `{ path, expires_at }`. The link works once, for one hour |

## Operations (administrator)

| Request | Purpose |
| --- | --- |
| `GET /admin/runtime` | `{ service: Service, counts: { members, devices, devices_online, apps, active_jobs, failed_jobs_24h }, storage: { files: number, bytes: number }, jobs: (Job & { owner: string })[], devices: (Device & { owner: string })[] }` |
| `POST /admin/runtime/probe` | Tests the signing service → `{ ok, message }` |
| `GET /health` | `{ ok: true }`. Says nothing about phones |

## Names from before the rename

The project used other names before it became Sidewake. `server/config/legacy.mjs` is the only place that knows them. It lets an existing installation keep its `.env`, database file, cookie and pairing tool:

- every `SIDEWAKE_*` variable falls back to its earlier name;
- the earlier cookie and client header are still accepted;
- an earlier database file is used when no new one exists;
- the signing engine receives its headers under both names, and both product names are accepted from it.
