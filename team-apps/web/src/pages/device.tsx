import { useEffect, useState } from 'react';
import { AppIcon } from '../components/app-icon';
import { Choice, Field, FormError, Switch, useSubmit } from '../components/form';
import { Icon } from '../components/icon';
import { Confirm, Dialog, Menu } from '../components/overlay';
import { PhoneFrame } from '../components/phone-frame';
import { focusOf, JobProgress, useLiveProgress } from '../components/progress';
import { useTitle } from '../components/shell';
import { Week } from '../components/week';
import { api, messageOf } from '../lib/api';
import { useDeviceDetail } from '../lib/device-detail';
import { ago, daysUntil, hasPassed, megabytes, onDay, shortDate } from '../lib/format';
import { Link, navigate } from '../lib/router';
import {
  byUrgency,
  describe,
  deviceLine,
  jobTitle,
  nextAction,
  phaseText,
  shortStatus,
  statusOf,
} from '../lib/status';
import type { AppStatus } from '../lib/status';
import {
  attempt,
  cancelJob,
  install,
  isActive,
  putJob,
  refresh,
  renew,
  selectPhone,
  setAutoRenew,
  toast,
  useAppState,
  useLight,
} from '../lib/store';
import type { AppleAccount, Device, DeviceDetail, Job, SignedApp } from '../lib/types';
import { NotFoundPage } from './not-found';

type Tab = 'apps' | 'account' | 'connection';

export function DevicePage({ id }: { id: string }) {
  const state = useAppState();
  const device = state.devices.find((item) => item.id === id);
  const { detail, load } = useDeviceDetail(id);
  const [tab, setTab] = useState<Tab>('apps');
  const [chosen, choose] = useState<string | null>(null);
  const [sheet, setSheet] = useState<'rename' | 'remove' | null>(null);
  useTitle(device?.name ?? 'iPhone');

  const items = device
    ? state.apps
        .map((app) => statusOf(app, device, state))
        .filter((item) => item.installation || item.job)
        .sort(byUrgency)
    : [];
  const focus = items.find((item) => item.app.id === chosen) ?? items[0] ?? null;
  useLight(focus?.app.icon_url ?? state.apps[0]?.icon_url);
  if (!device) return <NotFoundPage />;

  const library = new Set(state.apps.map((app) => app.bundle));
  const foreign = detail?.apps.filter((app) => !app.app_id && !library.has(app.bundle)) ?? [];
  const checking = state.jobs.find(
    (job) => job.kind === 'check' && job.device.id === id && isActive(job),
  );

  async function check() {
    const result = await attempt(() => api<{ job: Job }>('POST', `/devices/${id}/check`));
    if (result) putJob(result.job);
  }

  return (
    <div className="device-page">
      <section className="device-phone">
        <PhoneFrame>
          <div className="screen-grid">
            {items.map((item) => (
              <ScreenIcon
                key={item.app.id}
                status={item}
                on={tab === 'apps' && item === focus}
                pick={() => {
                  choose(item.app.id);
                  setTab('apps');
                }}
              />
            ))}
            <Link
              to="/apps"
              className="screen-icon is-add"
              onClick={() => selectPhone(id)}
              aria-label={`Install an app on ${device.name}`}
            >
              <span>
                <Icon name="plus" size={26} />
              </span>
              <small>Install</small>
            </Link>
          </div>
        </PhoneFrame>
      </section>

      <section className="device-info">
        <header className="device-head">
          <h1>{device.name}</h1>
          <p>
            <span className={device.online ? 'is-good' : ''}>{deviceLine(device)}</span>
            {!device.online && device.last_seen_at && (
              <span>last seen {ago(device.last_seen_at)}</span>
            )}
            {device.ios_version && <span>iOS {device.ios_version}</span>}
          </p>
          <div className="row">
            {!device.ready ? (
              <Link to={`/devices/${id}/setup`} className="btn main">
                Continue setup
              </Link>
            ) : (
              <button
                type="button"
                className="btn glass"
                disabled={!!checking}
                onClick={() => void check()}
              >
                {checking ? phaseText(checking) : 'Check connection'}
              </button>
            )}
            <Menu label="Manage iPhone" icon="more" align="start">
              {(close) => (
                <>
                  <button type="button" onClick={() => (close(), setSheet('rename'))}>
                    Rename
                  </button>
                  <Link to={`/devices/${id}/setup`} onClick={close}>
                    Setup steps
                  </Link>
                  <button type="button" onClick={() => (close(), setSheet('remove'))}>
                    Remove iPhone
                  </button>
                </>
              )}
            </Menu>
          </div>
          {device.last_error && !device.online && <p className="aside">{device.last_error}</p>}
        </header>

        <Choice<Tab>
          label="Section"
          hideLabel
          value={tab}
          change={setTab}
          options={[
            { value: 'apps', text: 'Apps' },
            { value: 'account', text: 'Apple account' },
            { value: 'connection', text: 'Connection' },
          ]}
        />

        <div className="device-tab" key={tab === 'apps' ? `apps-${focus?.app.id}` : tab}>
          {tab === 'apps' && (
            <>
              {focus ? (
                <Focus status={focus} device={device} />
              ) : (
                <div className="panel glass">
                  <h2>No apps yet</h2>
                  <p className="panel-text">Apps you install appear on the screen of this phone.</p>
                </div>
              )}
              {foreign.length > 0 && <Foreign apps={foreign} />}
              <History
                jobs={state.jobs
                  .filter((job) => job.device.id === id && !isActive(job))
                  .slice(0, 5)}
              />
            </>
          )}
          {tab === 'account' && <Account id={id} detail={detail} changed={load} />}
          {tab === 'connection' && <Connection detail={detail} device={device} />}
        </div>
      </section>

      {sheet === 'rename' && <Rename device={device} close={() => setSheet(null)} />}
      {sheet === 'remove' && (
        <Confirm
          title={`Remove ${device.name}`}
          text="Its pairing file, network profile and Apple sign-in are deleted from the server. Apps stay on the phone until their signatures end, but they no longer renew."
          action="Remove iPhone"
          run={async () => {
            if (!(await attempt(() => api('DELETE', `/devices/${id}`)))) return;
            toast(`${device.name} was removed.`);
            navigate('/devices', { replace: true });
            await refresh();
          }}
          close={() => setSheet(null)}
        />
      )}
    </div>
  );
}

function ScreenIcon({ status, on, pick }: { status: AppStatus; on: boolean; pick: () => void }) {
  const { app, job, expired, update } = status;
  const live = useLiveProgress(job);
  return (
    <button
      type="button"
      className={`screen-icon ${on ? 'on' : ''} ${expired ? 'is-expired' : ''}`}
      aria-pressed={on}
      onClick={pick}
    >
      <AppIcon name={app.name} src={app.icon_url} size="100%" focus={focusOf(job, live)} />
      <small className="num">{job?.progress ? `${Math.floor(live.percent)}%` : app.name}</small>
      {!job && (update || expired) && (
        <em className="dot unread">
          <span className="sr">{shortStatus(status)}</span>
        </em>
      )}
    </button>
  );
}

function Focus({ status, device }: { status: AppStatus; device: Device }) {
  const { app, installation, job, days, expired } = status;
  const live = useLiveProgress(job);
  const action = nextAction(status);
  return (
    <div className="panel glass">
      <h2>
        <span>
          {app.name}
          {installation && <small className="mono">{installation.version}</small>}
        </span>
        {installation && <Week days={days!} expired={expired} />}
      </h2>
      {job ? (
        <>
          <JobProgress job={job} live={live} />
          {job.can_cancel && (
            <button type="button" className="btn soft" onClick={() => void cancelJob(job)}>
              Cancel
            </button>
          )}
        </>
      ) : (
        <>
          <p className="panel-text">{describe({ ...status, last: null })}</p>
          <div className="row">
            <button
              type="button"
              className={`btn ${action ? 'main' : 'soft'}`}
              onClick={() =>
                void (action?.kind === 'install' ? install(app, device) : renew(app.id, device))
              }
            >
              {status.update ? `Update to ${app.latest!.version}` : 'Renew now'}
            </button>
            <Link
              to={`/apps/${app.id}`}
              className="btn soft"
              onClick={() => selectPhone(device.id)}
            >
              Versions
            </Link>
          </div>
        </>
      )}
      {installation && (
        <Switch
          label="Renew automatically"
          checked={installation.auto_renew}
          change={(value) => void setAutoRenew(installation, value)}
        />
      )}
    </div>
  );
}

function Foreign({ apps }: { apps: SignedApp[] }) {
  return (
    <div className="panel glass">
      <h2>Also signed with this account</h2>
      <p className="panel-text">These are on the phone but not in the library.</p>
      {apps.map((app) => (
        <div key={app.bundle} className="line">
          <span>
            <strong>{app.name}</strong>
            <small>
              {[
                app.version,
                hasPassed(app.expires_at) ? 'expired' : `works until ${shortDate(app.expires_at)}`,
              ]
                .filter(Boolean)
                .join(', ')}
            </small>
          </span>
          <Week days={daysUntil(app.expires_at)} expired={hasPassed(app.expires_at)} />
        </div>
      ))}
    </div>
  );
}

function History({ jobs }: { jobs: Job[] }) {
  if (!jobs.length) return null;
  return (
    <div className="panel glass">
      <h2>
        Recent
        <Link to="/activity" className="btn quiet">
          All activity
        </Link>
      </h2>
      {jobs.map((job) => (
        <div key={job.id} className="line">
          <span>
            <strong>{jobTitle(job)}</strong>
            <small>{job.message}</small>
          </span>
          <small>{ago(job.finished_at ?? job.updated_at)}</small>
        </div>
      ))}
    </div>
  );
}

function Account({
  id,
  detail,
  changed,
}: {
  id: string;
  detail: DeviceDetail | null;
  changed: () => Promise<void>;
}) {
  const [account, setAccount] = useState<AppleAccount | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const ready = !!detail?.account.ready;

  async function fetchAccount(again: boolean) {
    setBusy(true);
    try {
      setAccount(
        await api<AppleAccount>('GET', `/devices/${id}/account${again ? '?refresh=1' : ''}`),
      );
      setError('');
    } catch (reason) {
      setError(messageOf(reason));
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    if (ready) void fetchAccount(false);
  }, [ready, id]);

  if (!detail) return <div className="panel glass is-loading" aria-busy="true" />;
  if (!ready)
    return (
      <div className="panel glass">
        <h2>No Apple account</h2>
        <p className="panel-text">
          Apps on this phone are signed with an Apple account. Sign in once and it stays connected.
        </p>
        <Link to={`/devices/${id}/setup`} className="btn main">
          Sign in
        </Link>
      </div>
    );
  const ids = account?.app_ids;
  const used =
    ids?.max != null && ids.available != null
      ? ids.max - ids.available
      : (ids?.items.length ?? null);
  return (
    <>
      <div className="panel glass">
        <h2>
          {detail.account.apple_id}
          <button
            type="button"
            className="btn soft"
            disabled={busy}
            onClick={() => void fetchAccount(true)}
          >
            {busy ? 'Loading' : 'Refresh'}
          </button>
        </h2>
        {error && <FormError text={error} />}
        {account && (
          <>
            <p className="panel-text">
              {account.kind === 'free'
                ? 'A free Apple account. Signatures last 7 days and the number of apps is limited.'
                : 'A paid developer account.'}{' '}
              {account.team.name && `Team ${account.team.name}.`}
            </p>
            {ids?.max != null && used != null && (
              <div className="meter">
                <span>
                  <strong>App IDs</strong>
                  <small className="num">
                    {used} of {ids.max} in use
                  </small>
                </span>
                <span className="meter-marks" aria-hidden="true">
                  {Array.from({ length: Math.min(ids.max, 20) }, (_, index) => (
                    <i key={index} className={index < used ? 'lit' : ''} />
                  ))}
                </span>
              </div>
            )}
          </>
        )}
        <button type="button" className="btn quiet" onClick={() => setLeaving(true)}>
          Sign out of this account
        </button>
      </div>
      {!!ids?.items.length && (
        <div className="panel glass">
          <h2>App IDs</h2>
          {ids.items.map((item) => (
            <div key={item.identifier} className="line">
              <span>
                <strong>{item.name}</strong>
                <small className="mono">{item.identifier}</small>
              </span>
              {item.expires_at && (
                <small>
                  {hasPassed(item.expires_at) ? 'free now' : `free again ${onDay(item.expires_at)}`}
                </small>
              )}
            </div>
          ))}
        </div>
      )}
      {!!account?.certificates.length && (
        <div className="panel glass">
          <h2>Certificates</h2>
          {account.certificates.map((item, index) => (
            <div key={item.serial ?? index} className="line">
              <span>
                <strong>{item.machine_name ?? item.name ?? 'Certificate'}</strong>
                {item.serial && <small className="mono">{item.serial}</small>}
              </span>
              {item.expires_at && <small>until {shortDate(item.expires_at)}</small>}
            </div>
          ))}
        </div>
      )}
      {leaving && (
        <Confirm
          title="Sign out of the Apple account"
          text="Apps already on the phone keep working until their signatures end. They cannot renew until you sign in again."
          action="Sign out"
          run={async () => {
            if (await attempt(() => api('POST', `/devices/${id}/apple/logout`))) {
              setAccount(null);
              await Promise.all([changed(), refresh()]);
            }
          }}
          close={() => setLeaving(false)}
        />
      )}
    </>
  );
}

function Connection({ detail, device }: { detail: DeviceDetail | null; device: Device }) {
  if (!detail) return <div className="panel glass is-loading" aria-busy="true" />;
  const { network, phone, pairing } = detail;
  const wifi = network.mode === 'wifi';
  const rows: [string, string, boolean][] = [
    [
      wifi ? 'Wi-Fi' : 'VPN',
      wifi
        ? network.handshake_at
          ? `Last found on the network ${ago(network.handshake_at)}`
          : 'Not found on the network yet'
        : network.connected
          ? `Connected, last contact ${ago(network.handshake_at)}`
          : network.handshake_at
            ? `Not connected, last contact ${ago(network.handshake_at)}`
            : network.provisioned
              ? 'The profile was made but the phone has not connected yet'
              : 'No profile yet',
      network.connected,
    ],
    [
      'Phone',
      phone.checking
        ? 'Checking now'
        : phone.reachable
          ? `Answered ${ago(phone.checked_at)}`
          : (phone.error ??
            (phone.checked_at ? `Did not answer ${ago(phone.checked_at)}` : 'Not checked yet')),
      !!phone.reachable,
    ],
    [
      'Pairing',
      pairing.done ? 'The pairing file is stored and encrypted' : 'No pairing file yet',
      pairing.done,
    ],
  ];
  return (
    <div className="panel glass">
      <h2>Connection</h2>
      {rows.map(([name, text, good]) => (
        <div key={name} className="line">
          <span>
            <strong>{name}</strong>
            <small>{text}</small>
          </span>
          <small className={good ? 'is-good' : 'is-low'}>{good ? 'Good' : 'Needs attention'}</small>
        </div>
      ))}
      <dl className="facts">
        {network.address && (
          <div>
            <dt>Address</dt>
            <dd className="mono">{network.address}</dd>
          </div>
        )}
        {network.provisioned && !wifi && (
          <div>
            <dt>Traffic</dt>
            <dd className="num">
              {megabytes(network.sent)} sent, {megabytes(network.received)} received
            </dd>
          </div>
        )}
        <div>
          <dt>Added</dt>
          <dd>{shortDate(device.created_at)}</dd>
        </div>
      </dl>
      {!network.connected && (
        <p className="panel-text">
          {wifi
            ? `Unlock ${device.name} and connect it to the same Wi\u2011Fi as the server.`
            : `Open AmneziaWG on ${device.name}, turn the profile on and stay on Wi\u2011Fi.`}
        </p>
      )}
      <div className="row">
        <Link to={`/devices/${device.id}/setup?step=network`} className="btn soft">
          {wifi ? 'Network step' : 'Show the VPN profile'}
        </Link>
        <Link to={`/devices/${device.id}/setup?step=pairing`} className="btn quiet">
          Pair again
        </Link>
      </div>
    </div>
  );
}

function Rename({ device, close }: { device: Device; close: () => void }) {
  const form = useSubmit(async (data) => {
    await api('PATCH', `/devices/${device.id}`, { name: String(data.get('name')).trim() });
    await refresh();
    close();
  });
  return (
    <Dialog title="Rename iPhone" close={close}>
      <form onSubmit={form.submit}>
        <Field
          label="Name"
          name="name"
          defaultValue={device.name}
          minLength={2}
          maxLength={40}
          required
          autoFocus
        />
        <FormError text={form.error} />
        <div className="row end">
          <button type="button" className="btn quiet" onClick={close}>
            Cancel
          </button>
          <button className="btn main" disabled={form.busy}>
            Save name
          </button>
        </div>
      </form>
    </Dialog>
  );
}
