import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { Field, FormError, useSubmit } from '../components/form';
import { Icon } from '../components/icon';
import type { IconName } from '../components/icon';
import { PhoneFrame } from '../components/phone-frame';
import { PhoneScreen } from '../components/phone-screen';
import type { Screen } from '../components/phone-screen';
import { focusOf, useLiveProgress } from '../components/progress';
import { useTitle } from '../components/shell';
import { api } from '../lib/api';
import { copyText } from '../lib/copy';
import { useDeviceDetail } from '../lib/device-detail';
import { Link, navigate } from '../lib/router';
import { phaseText } from '../lib/status';
import {
  attempt,
  isActive,
  putJob,
  refresh,
  selectPhone,
  toast,
  useAppState,
  useLight,
} from '../lib/store';
import type { Device, DeviceDetail, Job, TunnelSetting } from '../lib/types';
import { NotFoundPage } from './not-found';

type StepId = 'pairing' | 'network' | 'account' | 'check';
const steps: { id: StepId; text: string; icon: IconName }[] = [
  { id: 'pairing', text: 'Pair', icon: 'cable' },
  { id: 'network', text: 'Network', icon: 'network' },
  { id: 'account', text: 'Apple account', icon: 'key' },
  { id: 'check', text: 'Check', icon: 'phone' },
];

/* Setup shows one step at a time. The phone starts out of focus and gets
   sharper with every step that is done. */
export function SetupPhonePage({ id }: { id: string | null }) {
  const state = useAppState();
  const device = state.devices.find((item) => item.id === id) ?? null;
  const { detail, load } = useDeviceDetail(id, 3000);
  const [asked, ask] = useState<StepId | null>(() => {
    const step = new URLSearchParams(location.search).get('step');
    return steps.find((item) => item.id === step)?.id ?? null;
  });
  const [screen, show] = useState<Screen>('store');
  useTitle(device ? `Set up ${device.name}` : 'Add iPhone');
  useLight(null);
  if (id && !device) return <NotFoundPage />;

  const done = {
    pairing: detail?.pairing.done ?? device?.setup.pairing ?? false,
    // A profile that exists is not enough here: the phone has to have used it once.
    network: detail ? detail.network.connected || !!detail.network.handshake_at : false,
    account: detail?.account.ready ?? device?.setup.account ?? false,
    check: device?.setup.check ?? false,
  };
  const step = asked ?? steps.find((item) => !done[item.id])?.id ?? 'check';
  const count = Object.values(done).filter(Boolean).length;
  const shown = !device
    ? null
    : step === 'pairing' && !done.pairing
      ? 'trust'
      : step === 'network'
        ? screen
        : null;
  const follow = async () => {
    ask(null);
    await Promise.all([load(), refresh()]);
  };

  return (
    <div className="setup-page">
      <PhoneFrame focus={shown ? 1 : device ? 0.2 + count * 0.2 : 0}>
        {shown ? (
          <PhoneScreen show={shown} />
        ) : (
          device && (
            <p className="screen-note">
              {device.name}
              <small>{count === 4 ? 'Ready' : `${count} of 4 steps`}</small>
            </p>
          )
        )}
      </PhoneFrame>
      <div className="setup-steps">
        {device && (
          <ol className="stepper">
            {steps.map((item) => (
              <li key={item.id}>
                <button
                  type="button"
                  className={`${item.id === step ? 'on' : ''} ${done[item.id] ? 'is-done' : ''}`}
                  aria-current={item.id === step ? 'step' : undefined}
                  onClick={() => ask(item.id)}
                >
                  <Icon name={done[item.id] ? 'check' : item.icon} />
                  {item.text}
                  {done[item.id] && <span className="sr"> done</span>}
                </button>
              </li>
            ))}
          </ol>
        )}
        <div className="setup-step" key={device ? step : 'name'}>
          {!device ? (
            <NameStep />
          ) : step === 'pairing' ? (
            <PairingStep device={device} done={done.pairing} next={follow} />
          ) : step === 'network' ? (
            <NetworkStep
              device={device}
              detail={detail}
              done={done.network}
              next={follow}
              load={load}
              show={show}
            />
          ) : step === 'account' ? (
            <AccountStep device={device} detail={detail} next={follow} load={load} />
          ) : (
            <CheckStep
              device={device}
              ready={count === 4}
              missing={steps.find((item) => item.id !== 'check' && !done[item.id])?.text}
            />
          )}
        </div>
      </div>
    </div>
  );
}

function StepHead({ title, children }: { title: string; children: ReactNode }) {
  return (
    <>
      <h1>{title}</h1>
      <p className="say">{children}</p>
    </>
  );
}

function NameStep() {
  const form = useSubmit(async (data) => {
    const { device } = await api<{ device: Device }>('POST', '/devices', {
      name: String(data.get('name')).trim(),
    });
    selectPhone(device.id);
    await refresh();
    navigate(`/devices/${device.id}/setup`, { replace: true });
  });
  return (
    <form onSubmit={form.submit}>
      <StepHead title="Whose iPhone is it?">
        The name is how you will find it later. You need the phone, its cable and a Windows computer
        once.
      </StepHead>
      <Field
        label="Name"
        name="name"
        placeholder="Sam's iPhone"
        minLength={2}
        maxLength={40}
        required
        autoFocus
        autoComplete="off"
      />
      <FormError text={form.error} />
      <button className="btn main big" disabled={form.busy}>
        Continue
      </button>
    </form>
  );
}

type Pairing = { id: string; token: string; expires_at: string };

function PairingStep({
  device,
  done,
  next,
}: {
  device: Device;
  done: boolean;
  next: () => Promise<void>;
}) {
  const [session, setSession] = useState<Pairing | null>(null);
  const [expired, setExpired] = useState(false);
  const [manual, setManual] = useState(false);
  const nextRef = useRef(next);
  nextRef.current = next;

  useEffect(() => {
    if (!session || expired) return;
    const timer = setInterval(async () => {
      const state = await api<{ used: boolean; expired: boolean }>(
        'GET',
        `/devices/${device.id}/pairing-session/${session.id}`,
      ).catch(() => null);
      if (state?.used) {
        clearInterval(timer);
        toast(`${device.name} is paired. You can unplug it.`);
        await nextRef.current();
      } else if (state?.expired) setExpired(true);
    }, 2000);
    return () => clearInterval(timer);
  }, [session, expired, device.id, device.name]);

  async function open() {
    const result = await attempt(() =>
      api<Pairing>('POST', `/devices/${device.id}/pairing-session`),
    );
    setExpired(false);
    setSession(result);
    return result;
  }
  async function copy() {
    const current = session && !expired ? session : await open();
    if (!current) return;
    const code = JSON.stringify({
      url: location.origin,
      sessionId: current.id,
      token: current.token,
    });
    if (await copyText(code)) toast('Copied. Go to the Connector, it picks the code up.');
    else
      toast(
        'The browser did not allow copying. Allow clipboard access and try again.',
        'attention',
      );
  }
  async function send(file: File | undefined) {
    if (!file) return;
    const current = session && !expired ? session : await open();
    if (!current) return;
    const body = new FormData();
    body.append('pairing', file);
    const sent = await attempt(() =>
      api('POST', `/pairing/${current.id}/upload`, body, { 'X-Pairing-Token': current.token }),
    );
    if (sent) {
      toast(`${device.name} is paired.`);
      await next();
    }
  }

  return (
    <>
      <StepHead title={done ? 'Paired' : 'Plug it in once'}>
        {done
          ? 'The pairing file is stored and encrypted. Pair again only if the phone was reset.'
          : 'A small Windows app pairs the phone and stays with you until it is connected. After that the cable is not needed again.'}
      </StepHead>
      <ol className="how">
        <li>
          <span>Open Sidewake Connector on a Windows computer. It needs no installation.</span>
          <a className="btn soft" href="/api/downloads/connector">
            <Icon name="download" />
            Download
          </a>
        </li>
        <li>
          <span>Copy the code and go to the Connector</span>
          <button type="button" className="btn main" onClick={() => void copy()}>
            <Icon name="copy" />
            Copy code
          </button>
        </li>
        <li>
          <span>Plug in the phone, unlock it and tap Trust</span>
        </li>
      </ol>
      {session && (
        <Waiting>
          {expired
            ? 'The code ran out after 10 minutes. Copy a new one.'
            : 'Waiting for the phone. This page moves on by itself.'}
        </Waiting>
      )}
      {manual ? (
        <label className="file-line glass">
          <Icon name="file" />
          <span>
            <strong>Choose the pairing file</strong>
            <small>rp-pairing.plist, made with another tool</small>
          </span>
          <input
            type="file"
            accept=".plist"
            onChange={(event) => void send(event.target.files?.[0])}
          />
        </label>
      ) : (
        <button type="button" className="text-btn" onClick={() => setManual(true)}>
          I already have a pairing file
        </button>
      )}
      {done && (
        <button type="button" className="btn glass big" onClick={() => void next()}>
          Continue
        </button>
      )}
    </>
  );
}

const waysOn = {
  store: {
    title: 'Get AmneziaWG',
    text: (name: string) => `This free VPN app connects ${name} to your server, at home and away.`,
  },
  add: { title: 'Add the tunnel', text: () => 'The code below holds everything the app needs.' },
  switch: {
    title: 'Turn it on',
    text: () =>
      'Leave it on. Apps renew by themselves while it is connected, and only traffic to this server goes through it.',
  },
};
type NetworkPage = keyof typeof waysOn;
const storeLink = 'https://apps.apple.com/app/amneziawg/id6478942365';

function NetworkStep({
  device,
  detail,
  done,
  next,
  load,
  show,
}: {
  device: Device;
  detail: DeviceDetail | null;
  done: boolean;
  next: () => Promise<void>;
  load: () => Promise<void>;
  show: (screen: Screen) => void;
}) {
  const network = detail?.network;
  const wifi = network?.mode === 'wifi';
  const made = useRef(false);
  const [page, setPage] = useState<NetworkPage>('store');
  const [settings, setSettings] = useState<TunnelSetting[] | null>(null);
  const here = network?.connected ? 'switch' : page;

  useEffect(() => {
    if (wifi || !network || network.provisioned || !network.configured || made.current) return;
    made.current = true;
    void attempt(() => api('POST', `/devices/${device.id}/network`)).then(load);
  }, [network, wifi, device.id, load]);
  useEffect(() => {
    show(wifi ? 'wifi' : here === 'add' && settings ? 'by-hand' : here);
  }, [wifi, here, settings, show]);

  async function byHand() {
    const result = await attempt(() =>
      api<{ settings: TunnelSetting[] }>('GET', `/devices/${device.id}/network/settings`),
    );
    if (result) setSettings(result.settings);
  }

  if (!network) return <div className="panel glass is-loading" aria-busy="true" />;
  if (!network.configured)
    return (
      <>
        <StepHead title="The VPN is not set up">
          The server has no VPN address yet, so phones cannot reach it. An administrator has to
          finish the server setup first.
        </StepHead>
        <button type="button" className="btn glass big" onClick={() => void load()}>
          Look again
        </button>
      </>
    );
  const on = (
    <button type="button" className="btn main big" onClick={() => void next()}>
      Continue
    </button>
  );
  if (wifi)
    return (
      <>
        <StepHead title={network.connected ? 'On the network' : `Same Wi\u2011Fi`}>
          {network.connected
            ? `The server found ${device.name}. No VPN is needed.`
            : `Connect ${device.name} to the Wi\u2011Fi the server uses, unlock it and unplug the cable. No VPN is needed.`}
        </StepHead>
        <Waiting good={network.connected}>
          {network.connected ? 'Connected' : `Looking for ${device.name} on the network`}
        </Waiting>
        {done && on}
      </>
    );
  if (network.connected)
    return (
      <>
        <StepHead title="On the network">
          {device.name} is connected. Keep the tunnel on so apps can renew by themselves.
        </StepHead>
        <Waiting good>Connected</Waiting>
        {on}
      </>
    );
  return (
    <>
      <StepHead title={waysOn[here].title}>{waysOn[here].text(device.name)}</StepHead>
      {here === 'store' && (
        <>
          <ol className="how">
            <li>
              <span>Open the App Store on {device.name}, search for AmneziaWG and tap Get</span>
              <a className="btn soft" href={storeLink} target="_blank" rel="noreferrer">
                App Store
              </a>
            </li>
            <li>
              <span>Wait until it is installed. An account is not needed.</span>
            </li>
          </ol>
          <button type="button" className="btn main big" onClick={() => setPage('add')}>
            It is installed
          </button>
        </>
      )}
      {here === 'add' && (
        <>
          {settings ? (
            <ByHand settings={settings} />
          ) : (
            <div className="network">
              <div className="qr">
                {network.provisioned && (
                  <img
                    src={`/api/devices/${device.id}/network/qr`}
                    alt="QR code of the VPN profile"
                  />
                )}
              </div>
              <ol className="how">
                <li>
                  <span>Open AmneziaWG and tap the plus</span>
                </li>
                <li>
                  <span>Tap Create from QR code and scan this one</span>
                </li>
                <li>
                  <span>Name it Sidewake and tap Save</span>
                </li>
                <li>
                  <span>Tap Allow and enter the passcode of the phone</span>
                </li>
              </ol>
            </div>
          )}
          <div className="row">
            <button type="button" className="btn main big" onClick={() => setPage('switch')}>
              I saved it
            </button>
            <button
              type="button"
              className="btn glass big"
              onClick={() => (settings ? setSettings(null) : void byHand())}
            >
              {settings ? 'Scan instead' : 'Type it instead'}
            </button>
            <a className="btn quiet" href={`/api/devices/${device.id}/network/profile`}>
              Save as file
            </a>
            <button type="button" className="btn quiet" onClick={() => setPage('store')}>
              Back
            </button>
          </div>
          <p className="hint">
            Doing this on the phone itself? Save the file, open it and share it to AmneziaWG.
          </p>
        </>
      )}
      {here === 'switch' && (
        <>
          <ol className="how">
            <li>
              <span>In AmneziaWG, tap the switch next to Sidewake</span>
            </li>
            <li>
              <span>Stay on this page until it says connected</span>
            </li>
          </ol>
          <Waiting>Waiting for {device.name} to connect</Waiting>
          <button type="button" className="btn glass big" onClick={() => setPage('add')}>
            Back
          </button>
        </>
      )}
    </>
  );
}

function Waiting({ good, children }: { good?: boolean; children: ReactNode }) {
  return (
    <p className={`waiting ${good ? 'is-good' : ''}`} role="status">
      <span>{children}</span>
    </p>
  );
}

/* The profile as values, for a phone whose camera cannot scan. */
function ByHand({ settings }: { settings: TunnelSetting[] }) {
  return (
    <div className="by-hand panel glass">
      <p className="panel-text">
        In AmneziaWG choose Create from scratch and fill in these values.
      </p>
      {(['Interface', 'Peer'] as const).map((group) => (
        <dl key={group}>
          <h2>{group}</h2>
          {settings
            .filter((item) => item.group === group)
            .map((item) => (
              <div key={item.name}>
                <dt>{item.name}</dt>
                <dd className="mono">{item.value}</dd>
                <button
                  type="button"
                  className="square"
                  aria-label={`Copy ${item.name}`}
                  onClick={async () => {
                    if (await copyText(item.value)) toast(`${item.name} was copied.`);
                  }}
                >
                  <Icon name="copy" />
                </button>
              </div>
            ))}
        </dl>
      ))}
    </div>
  );
}

function AccountStep({
  device,
  detail,
  next,
  load,
}: {
  device: Device;
  detail: DeviceDetail | null;
  next: () => Promise<void>;
  load: () => Promise<void>;
}) {
  const account = detail?.account;
  const [sent, setSent] = useState(false);
  const phase = account?.phase;
  useEffect(() => {
    if (phase !== 'working') setSent(false);
  }, [phase]);
  const login = useSubmit(async (data, form) => {
    await api('POST', `/devices/${device.id}/apple/login`, {
      apple_id: String(data.get('apple_id')).trim(),
      password: data.get('password'),
    });
    form.reset();
    setSent(true);
    await load();
  });
  const code = useSubmit(async (data, form) => {
    await api('POST', `/devices/${device.id}/apple/code`, { code: data.get('code') });
    form.reset();
    await load();
  });

  if (account?.ready && phase !== 'working' && phase !== 'needs_code')
    return (
      <>
        <StepHead title="Signed in">
          Apps on {device.name} are signed with {account.apple_id}.
        </StepHead>
        <button type="button" className="btn main big" onClick={() => void next()}>
          Continue
        </button>
      </>
    );
  if (phase === 'needs_code')
    return (
      <form onSubmit={code.submit}>
        <StepHead title="Enter the code">
          Apple sent six digits to the devices of this account.
        </StepHead>
        <CodeField />
        <FormError
          text={
            code.error ||
            (account?.code_error ? 'Apple did not accept that code. Enter the newest one.' : '')
          }
        />
        <div className="row">
          <button className="btn main big" disabled={code.busy}>
            Continue
          </button>
          <button
            type="button"
            className="btn quiet"
            onClick={() =>
              void attempt(() => api('POST', `/devices/${device.id}/apple/resend`)).then(
                (result) => result && toast('Apple is sending a new code.'),
              )
            }
          >
            Send a new code
          </button>
        </div>
      </form>
    );
  if (phase === 'working' || sent)
    return (
      <>
        <StepHead title="Signing in">
          Apple is checking the account. This usually takes less than a minute.
        </StepHead>
        <p className="waiting" role="status">
          Waiting for Apple
        </p>
      </>
    );
  return (
    <form onSubmit={login.submit}>
      <StepHead title="Sign in with Apple">
        Apps need a signature from an Apple account. The password goes to the signing service on
        this server and is not kept by the portal.
      </StepHead>
      <Field
        label="Apple account email"
        name="apple_id"
        type="email"
        autoComplete="off"
        required
        maxLength={200}
      />
      <Field
        label="Password"
        name="password"
        type="password"
        autoComplete="off"
        required
        maxLength={200}
      />
      <FormError
        text={
          login.error ||
          (phase === 'failed'
            ? (account?.error ?? 'Apple refused the sign-in. Check the email and password.')
            : '')
        }
      />
      <button className="btn main big" disabled={login.busy}>
        Sign in
      </button>
    </form>
  );
}

/* One real input, drawn as six places. */
function CodeField() {
  const [value, setValue] = useState('');
  return (
    <label className="code">
      <span className="sr">Six digit code</span>
      <input
        name="code"
        inputMode="numeric"
        autoComplete="one-time-code"
        pattern="[0-9]{6}"
        maxLength={6}
        required
        autoFocus
        value={value}
        onChange={(event) => {
          const digits = event.target.value.replace(/\D/g, '');
          setValue(digits);
          if (digits.length === 6) setTimeout(() => event.target.form?.requestSubmit(), 0);
        }}
      />
      <span className="code-places" aria-hidden="true">
        {Array.from({ length: 6 }, (_, index) => (
          <i key={index} className={index === value.length ? 'on' : ''}>
            {value[index]}
          </i>
        ))}
      </span>
    </label>
  );
}

function CheckStep({
  device,
  ready,
  missing,
}: {
  device: Device;
  ready: boolean;
  missing?: string;
}) {
  const state = useAppState();
  const job =
    state.jobs.find((item) => item.kind === 'check' && item.device.id === device.id) ?? null;
  const active = !!job && isActive(job);
  const live = useLiveProgress(active ? job : null);
  async function start() {
    const result = await attempt(() => api<{ job: Job }>('POST', `/devices/${device.id}/check`));
    if (result) putJob(result.job);
  }
  if (ready && !active)
    return (
      <>
        <StepHead title={`${device.name} is ready`}>
          Everything answered. Apps install and renew over Wi{'\u2011'}Fi from now on.
        </StepHead>
        <div className="row">
          <Link to="/apps" className="btn main big">
            Choose an app
          </Link>
          <Link to={`/devices/${device.id}`} className="btn glass big">
            Open {device.name}
          </Link>
        </div>
      </>
    );
  return (
    <>
      <StepHead title="One last look">
        {missing
          ? `Finish the step "${missing}" first. Then the server can reach ${device.name}.`
          : `Unlock ${device.name} and leave it on Wi\u2011Fi. The server connects to it once to confirm.`}
      </StepHead>
      {active ? (
        <p className="waiting" role="status" style={{ opacity: 0.6 + focusOf(job, live) * 0.4 }}>
          {job.status === 'waiting' ? job.message : phaseText(job)}
        </p>
      ) : (
        job && job.status !== 'succeeded' && <FormError text={job.message} />
      )}
      <button
        type="button"
        className="btn main big"
        disabled={active || !!missing}
        onClick={() => void start()}
      >
        {active ? 'Checking' : 'Check now'}
      </button>
    </>
  );
}
