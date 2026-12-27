import { compareVersions, daysUntil, hasPassed, megabytes, onDay } from './format';
import { isActive } from './store';
import type { App, Device, Installation, Job, State } from './types';

export type AppStatus = {
  app: App;
  phone: Device | null;
  installation: Installation | null;
  job: Job | null; // the active request for this app on this phone
  last: Job | null; // the newest finished request, when it did not succeed
  days: number | null; // calendar days until the signature ends
  expired: boolean;
  update: boolean;
  wifi: boolean; // the server finds phones on its own Wi-Fi instead of a VPN
};

const troubled = ['failed', 'needs_review'];

export function statusOf(app: App, phone: Device | null, state: State): AppStatus {
  const installation =
    (phone &&
      state.installations.find((item) => item.app_id === app.id && item.device_id === phone.id)) ||
    null;
  const jobs = state.jobs.filter((job) => job.app?.id === app.id && job.device.id === phone?.id);
  const newest = jobs.find((job) => !isActive(job));
  const days = installation ? daysUntil(installation.expires_at) : null;
  return {
    app,
    phone,
    installation,
    job: jobs.find(isActive) ?? null,
    last: newest && troubled.includes(newest.status) ? newest : null,
    days,
    expired: !!installation && hasPassed(installation.expires_at),
    update: !!installation?.update_available && !!app.latest,
    wifi: state.service.network.mode === 'wifi',
  };
}

/* Running first, then expired, then updates, then whatever ends soonest. */
export function byUrgency(a: AppStatus, b: AppStatus) {
  const weight = (item: AppStatus) =>
    item.job ? 0 : item.expired ? 1 : item.update ? 2 : item.installation ? 3 : 4;
  return (
    weight(a) - weight(b) || (a.days ?? 99) - (b.days ?? 99) || a.app.name.localeCompare(b.app.name)
  );
}

export function jobVerb(job: Job) {
  if (job.kind === 'renew') return 'Renewing';
  if (job.kind === 'check') return 'Checking';
  if (!job.from_version || !job.version || job.from_version === job.version.version)
    return 'Installing';
  return compareVersions(job.from_version, job.version.version) > 0
    ? `Going back to ${job.version.version}`
    : `Updating to ${job.version.version}`;
}

export function jobTitle(job: Job) {
  const app = job.app?.name ?? 'app';
  if (job.kind === 'check') return `Connection check`;
  if (job.kind === 'renew') return `Renew ${app}`;
  if (job.from_version && job.version && job.from_version !== job.version.version)
    return `${app} ${job.from_version} to ${job.version.version}`;
  return `Install ${app}${job.version ? ` ${job.version.version}` : ''}`;
}

export function phaseText(job: Job) {
  if (job.status === 'waiting') {
    const waits: Record<string, string> = {
      phone: `Waiting for ${job.device.name}`,
      pairing: 'Waiting for the pairing file',
      network: 'Waiting for the network step',
      account: 'Waiting for the Apple account',
      code: 'Waiting for the Apple code',
      service: 'Waiting for the signing service',
    };
    return waits[job.waiting_for ?? ''] ?? 'Next in line';
  }
  const phases: Record<string, string> = {
    preparing: `Connecting to ${job.device.name}`,
    signing: 'Signing',
    sending: `Sending to ${job.device.name}`,
    installing: 'Installing',
    renewing: 'Renewing the signature',
    checking: 'Checking the result',
  };
  return phases[job.phase] ?? 'Starting';
}

/* One sentence about an app on a phone. */
export function describe(status: AppStatus) {
  const { app, phone, installation, update, expired, last } = status;
  if (!phone) return app.subtitle || app.description;
  if (last && !installation) return last.message;
  if (!installation) {
    if (!app.latest) return 'No version has been published yet.';
    const size = megabytes(app.latest.size);
    return `Not on ${phone.name} yet. Version ${app.latest.version}${size ? `, ${size}` : ''}.`;
  }
  const ends = onDay(installation.expires_at);
  if (expired) return `Stopped opening ${ends}. Renew it to use it again.`;
  if (update) {
    const size = megabytes(app.latest!.size);
    return `Version ${app.latest!.version} is ready${size ? `, ${size}` : ''}. You have ${installation.version}.`;
  }
  if (!phone.online && status.days! <= 3)
    return `Stops working ${ends}. ${reach(status)} so it can renew.`;
  if (!installation.auto_renew) return `Works until ${plainDay(ends)}. Automatic renewal is off.`;
  return `Works until ${plainDay(ends)} and renews by itself before then.`;
}

/* How to bring a phone back within reach of the server. */
const reach = ({ phone, wifi }: AppStatus) =>
  wifi
    ? `Bring ${phone!.name} back to the Wi\u2011Fi of the server`
    : `Connect ${phone!.name} to Wi\u2011Fi and open AmneziaWG`;

const plainDay = (text: string) => text.replace(/^on /, '');

export function shortStatus(status: AppStatus) {
  const { installation, job, update, expired, app } = status;
  if (job) return jobVerb(job);
  if (!installation) return 'Not installed';
  if (expired) return 'Expired';
  if (update) return `${app.latest!.version} is ready`;
  if (status.days === 0) return 'Ends today';
  if (status.days === 1) return 'Ends tomorrow';
  return `${status.days} days left`;
}

/* What the main button does. Returns null when nothing needs doing. */
export function nextAction(status: AppStatus): { label: string; kind: 'install' | 'renew' } | null {
  const { app, phone, installation, update, expired, days } = status;
  if (!phone) return null;
  if (!installation) return app.latest ? { label: 'Install', kind: 'install' } : null;
  if (expired) return { label: update ? 'Update' : 'Renew', kind: update ? 'install' : 'renew' };
  if (update) return { label: 'Update', kind: 'install' };
  if (days !== null && days <= 3) return { label: 'Renew', kind: 'renew' };
  return null;
}

export function deviceLine(device: Device) {
  const left = Object.values(device.setup).filter((done) => !done).length;
  if (left) return `${left} ${left === 1 ? 'step' : 'steps'} left to set up`;
  return device.online ? 'Connected' : 'Not connected';
}
