import { useState } from 'react';
import type { CSSProperties } from 'react';
import { AppIcon } from '../components/app-icon';
import { Icon } from '../components/icon';
import { Bar, focusOf, JobProgress, useLiveProgress } from '../components/progress';
import { useTitle } from '../components/shell';
import { Week } from '../components/week';
import { daysUntil, onDay, plural } from '../lib/format';
import { Link } from '../lib/router';
import {
  byUrgency,
  describe,
  deviceLine,
  nextAction,
  phaseText,
  shortStatus,
  statusOf,
} from '../lib/status';
import type { AppStatus } from '../lib/status';
import {
  cancelJob,
  install,
  renew,
  retryJob,
  selectPhone,
  useAppState,
  useLight,
  usePhone,
} from '../lib/store';
import type { Device } from '../lib/types';

export function HomePage() {
  useTitle('Home');
  const state = useAppState();
  const phone = usePhone();
  const [chosen, choose] = useState<string | null>(null);

  const mine = phone
    ? state.apps
        .map((app) => statusOf(app, phone, state))
        .filter((item) => item.installation || item.job)
        .sort(byUrgency)
    : [];
  const focus = mine.find((item) => item.app.id === chosen) ?? mine[0] ?? null;
  const suggestion = state.apps.find((app) => app.featured) ?? state.apps[0];
  useLight(focus?.app.icon_url ?? suggestion?.icon_url ?? null);

  return (
    <div className="home">
      <div className="stage">
        <section className="hero" aria-label="Selected app">
          {!phone ? (
            <Start
              title="Start with your iPhone"
              text="Add it once. After that you can install, update and renew apps from here."
              to="/devices/new"
              action="Add iPhone"
            />
          ) : !phone.ready && !mine.length ? (
            <Start
              title={`Finish ${phone.name}`}
              text={`${deviceLine(phone)}. Apps can be installed after that.`}
              to={`/devices/${phone.id}/setup`}
              action="Continue setup"
            />
          ) : !focus ? (
            <Start
              title="Ready for the first app"
              text={`${phone.name} is set up. Choose an app and it installs over Wi\u2011Fi.`}
              to="/apps"
              action="Browse apps"
            />
          ) : (
            mine.map((item) => <Slide key={item.app.id} status={item} on={item === focus} />)
          )}
        </section>
        {state.devices.length > 0 && <Phones selected={phone} />}
      </div>
      {phone && mine.length > 0 && (
        <section className="dock glass" aria-label={`Apps on ${phone.name}`}>
          {mine.map((item) => (
            <DockItem
              key={item.app.id}
              status={item}
              on={item === focus}
              pick={() => choose(item.app.id)}
            />
          ))}
          <Link to="/apps" className="dock-item is-add">
            <span className="dock-add">
              <Icon name="plus" />
            </span>
            <span>
              <strong>Install an app</strong>
              <small>Open library</small>
            </span>
          </Link>
        </section>
      )}
    </div>
  );
}

function Start({ title, text, to, action }: Record<'title' | 'text' | 'to' | 'action', string>) {
  return (
    <div className="slide on is-start">
      <h1>{title}</h1>
      <p className="say">{text}</p>
      <div className="acts">
        <Link to={to} className="btn main big">
          {action}
        </Link>
      </div>
    </div>
  );
}

/* Long names get smaller letters instead of a cut or a broken word. */
export const nameSize = (name: string) =>
  ({
    '--length': Math.max(7, ...name.split(' ').map((word) => word.length), name.length * 0.62),
  }) as CSSProperties;

function Slide({ status, on }: { status: AppStatus; on: boolean }) {
  const { app, phone, job, last } = status;
  const live = useLiveProgress(job);
  const action = nextAction(status);
  return (
    <div className={`slide ${on ? 'on' : ''}`} inert={!on}>
      <AppIcon
        name={app.name}
        src={app.icon_url}
        size="var(--hero-icon)"
        focus={focusOf(job, live)}
        morph={on}
        className="is-raised"
      />
      <h1 style={nameSize(app.name)}>{app.name}</h1>
      <p className="say">{job ? `On ${phone!.name}` : describe(status)}</p>
      <div className="acts">
        {job ? (
          <>
            <JobProgress job={job} live={live} />
            {job.can_cancel && (
              <button type="button" className="btn glass" onClick={() => void cancelJob(job)}>
                Cancel
              </button>
            )}
          </>
        ) : (
          <>
            {action && (
              <button
                type="button"
                className="btn main big"
                onClick={() =>
                  void (action.kind === 'renew' ? renew(app.id, phone!) : install(app, phone!))
                }
              >
                {action.label}
              </button>
            )}
            <Link to={`/apps/${app.id}`} className="btn glass big">
              Versions
            </Link>
          </>
        )}
      </div>
      {!job && last && (
        <p className="aside">
          {last.message}{' '}
          {last.can_retry && (
            <button
              type="button"
              className="text-btn"
              onClick={() => void retryJob(last, last.status === 'needs_review')}
            >
              {last.status === 'needs_review' ? 'I checked, try again' : 'Try again'}
            </button>
          )}
        </p>
      )}
    </div>
  );
}

function DockItem({ status, on, pick }: { status: AppStatus; on: boolean; pick: () => void }) {
  const { app, job, installation, days, expired } = status;
  const live = useLiveProgress(job);
  return (
    <button
      type="button"
      className={`dock-item ${on ? 'on' : ''}`}
      aria-pressed={on}
      onClick={pick}
    >
      <AppIcon
        name={app.name}
        src={app.icon_url}
        size="var(--dock-icon)"
        focus={focusOf(job, live)}
      />
      <span>
        <strong>{app.name}</strong>
        <small className="num">
          {job?.progress
            ? `${shortStatus(status)}, ${Math.floor(live.percent)}%`
            : job
              ? phaseText(job)
              : shortStatus(status)}
        </small>
        {job ? (
          <Bar value={job.progress ? live.percent : null} label={app.name} />
        ) : (
          installation && <Week days={days!} expired={expired} />
        )}
      </span>
    </button>
  );
}

function Phones({ selected }: { selected: Device | null }) {
  const state = useAppState();
  return (
    <aside className="phones glass" aria-label="Your iPhones">
      <h2>
        Your iPhones
        <Link to="/devices/new" className="square" aria-label="Add iPhone">
          <Icon name="plus" />
        </Link>
      </h2>
      {state.devices.map((device) => {
        const here = state.installations.filter((item) => item.device_id === device.id);
        const next = here.map((item) => item.expires_at).sort()[0];
        return (
          <button
            key={device.id}
            type="button"
            className={`phone-row ${device.id === selected?.id ? 'on' : ''} ${device.online ? '' : 'is-away'}`}
            aria-pressed={device.id === selected?.id}
            onClick={() => selectPhone(device.id)}
          >
            <span className="mini-phone">
              {here.slice(0, 8).map((item) => {
                const app = state.apps.find((other) => other.id === item.app_id);
                return (
                  app && <AppIcon key={app.id} name={app.name} src={app.icon_url} size="100%" />
                );
              })}
            </span>
            <span>
              <strong>{device.name}</strong>
              <small>{deviceLine(device)}</small>
              <small className={next && daysUntil(next) <= 2 ? 'is-low' : ''}>
                {next
                  ? `${plural(here.length, 'app')}, next renewal due ${onDay(next)}`
                  : 'No apps yet'}
              </small>
            </span>
          </button>
        );
      })}
    </aside>
  );
}
