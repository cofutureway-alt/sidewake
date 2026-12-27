// Mirrors docs/api.md. Change the contract first.

export type User = {
  id: string;
  name: string;
  email: string;
  role: 'admin' | 'member';
  disabled: boolean;
};

export type Version = {
  id: string;
  version: string;
  build: string | null;
  size: number | null;
  min_ios: string | null;
  extensions: string[];
  notes: string;
  published: boolean;
  is_latest: boolean;
  created_at: string;
};

export const categories = ['Productivity', 'People', 'Communication', 'Tools'] as const;
export type Category = (typeof categories)[number];

export type App = {
  id: string;
  name: string;
  subtitle: string;
  description: string;
  category: Category;
  bundle: string;
  published: boolean;
  featured: boolean;
  icon_url: string | null;
  latest: Version | null;
  versions: Version[];
  created_at: string;
  updated_at: string;
};

export type Device = {
  id: string;
  name: string;
  created_at: string;
  ios_version: string | null;
  online: boolean;
  last_seen_at: string | null;
  checked_at: string | null;
  last_error: string | null;
  setup: { pairing: boolean; network: boolean; account: boolean; check: boolean };
  ready: boolean;
};

export type Installation = {
  device_id: string;
  app_id: string;
  version_id: string | null;
  version: string;
  installed_at: string | null;
  verified_at: string;
  expires_at: string;
  auto_renew: boolean;
  update_available: boolean;
};

export type JobPhase =
  'waiting' | 'preparing' | 'signing' | 'sending' | 'installing' | 'renewing' | 'checking' | 'done';

export type Job = {
  id: string;
  kind: 'install' | 'renew' | 'check';
  status: 'waiting' | 'running' | 'succeeded' | 'failed' | 'needs_review' | 'cancelled';
  phase: JobPhase;
  waiting_for: null | 'queue' | 'phone' | 'pairing' | 'network' | 'account' | 'code' | 'service';
  device: { id: string; name: string };
  app: { id: string; name: string; icon_url: string | null } | null;
  version: { id: string | null; version: string } | null;
  from_version: string | null;
  message: string;
  progress: {
    percent: number;
    estimated: boolean;
    bytes_sent: number | null;
    bytes_total: number | null;
    eta_seconds: number | null;
  } | null;
  without_extensions: boolean;
  created_at: string;
  updated_at: string;
  finished_at: string | null;
  can_cancel: boolean;
  can_retry: boolean;
};

export type Notice = {
  id: string;
  title: string;
  detail: string;
  read: boolean;
  created_at: string;
  device_id: string | null;
  app_id: string | null;
};

export type Service = {
  signing: { online: boolean; configured: boolean; message: string };
  network: { mode: 'vpn' | 'wifi'; online: boolean; configured: boolean };
  mail: { configured: boolean };
};

export type Import = {
  id: string;
  source: 'link' | 'file';
  file_name: string;
  phase: 'receiving' | 'reading' | 'ready' | 'failed';
  bytes: number;
  total: number | null;
  bytes_per_second: number | null;
  error: string | null;
  auto_publish: boolean;
  metadata: {
    name: string;
    bundle: string;
    version: string;
    build: string | null;
    min_ios: string | null;
    extensions: string[];
    size: number;
    developer: string | null;
    category: Category;
    icon_url: string | null;
  } | null;
  match: {
    app_id: string;
    name: string;
    latest_version: string | null;
    same_version: boolean;
  } | null;
  created_at: string;
};

export type Settings = { email_notifications: boolean; renewal_reminder: boolean };

export type State = {
  user: User;
  service: Service;
  apps: App[];
  devices: Device[];
  installations: Installation[];
  jobs: Job[];
  notifications: Notice[];
  unread: number;
  settings: Settings;
};

export type SignedApp = {
  bundle: string;
  name: string;
  version: string | null;
  expires_at: string;
  app_id: string | null;
  icon_url: string | null;
  extensions: { bundle: string; name: string; expires_at: string }[];
};

export type DeviceDetail = {
  device: Device;
  pairing: { done: boolean };
  network: {
    mode: 'vpn' | 'wifi';
    configured: boolean;
    provisioned: boolean;
    applied: boolean;
    connected: boolean;
    handshake_at: string | null;
    address: string | null;
    received: number;
    sent: number;
  };
  account: {
    ready: boolean;
    apple_id: string | null;
    phase: 'idle' | 'working' | 'needs_code' | 'failed';
    code_error: boolean;
    error: string | null;
  };
  phone: {
    reachable: boolean | null;
    checking: boolean;
    checked_at: string | null;
    error: string | null;
    ios_version: string | null;
  };
  apps: SignedApp[];
};

export type AppleAccount = {
  team: { id: string; name: string | null; type: string | null; status: string | null };
  kind: 'free' | 'developer';
  app_ids: {
    max: number | null;
    available: number | null;
    items: { identifier: string; name: string; expires_at: string | null }[];
  };
  certificates: {
    serial: string | null;
    name: string | null;
    machine_name: string | null;
    expires_at: string | null;
  }[];
  limits: {
    installed_apps: number | null;
    app_ids: number | null;
    certificates: number | null;
  };
  fetched_at: string;
};

export type Runtime = {
  service: Service;
  counts: {
    members: number;
    devices: number;
    devices_online: number;
    apps: number;
    active_jobs: number;
    failed_jobs_24h: number;
  };
  storage: { files: number; bytes: number };
  jobs: (Job & { owner: string })[];
  devices: (Device & { owner: string })[];
};

export type TunnelSetting = { group: 'Interface' | 'Peer'; name: string; value: string };
