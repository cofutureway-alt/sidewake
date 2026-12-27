import { AppIcon } from '../components/app-icon';
import { Icon } from '../components/icon';
import { Empty, PageHead, useTitle } from '../components/shell';
import { daysUntil, onDay, plural, shortWeekday } from '../lib/format';
import { Link } from '../lib/router';
import { deviceLine } from '../lib/status';
import { isActive, useAppState, useLight } from '../lib/store';
import type { Device } from '../lib/types';

const DAY = 86_400_000;

/* Every iPhone on one week. An app sits on the day its signature ends, so what
   needs attention is always on the left. */
export function DevicesPage() {
  useTitle('Devices');
  const state = useAppState();
  const soonest = [...state.installations].sort((a, b) =>
    a.expires_at.localeCompare(b.expires_at),
  )[0];
  const app = state.apps.find((item) => item.id === soonest?.app_id);
  useLight(app?.icon_url ?? state.apps[0]?.icon_url);
  return (
    <>
      <PageHead
        title="Devices"
        text={state.devices.length ? 'Each app sits on the day its signature ends.' : undefined}
      >
        <Link to="/devices/new" className="btn glass">
          <Icon name="plus" />
          Add iPhone
        </Link>
      </PageHead>
      {!state.devices.length ? (
        <Empty
          title="No iPhone yet"
          text="Setup takes a few minutes: a cable once, the network and an Apple account."
        >
          <Link to="/devices/new" className="btn main">
            Add iPhone
          </Link>
        </Empty>
      ) : (
        <div className="week-board glass">
          <div className="week-days" aria-hidden="true">
            {Array.from({ length: 8 }, (_, index) => (
              <span key={index}>{index ? shortWeekday(Date.now() + index * DAY) : 'Today'}</span>
            ))}
          </div>
          {state.devices.map((device) => (
            <Lane key={device.id} device={device} />
          ))}
        </div>
      )}
    </>
  );
}

function Lane({ device }: { device: Device }) {
  const state = useAppState();
  const items = state.installations
    .filter((item) => item.device_id === device.id)
    .map((item) => ({
      ...item,
      app: state.apps.find((app) => app.id === item.app_id),
      day: Math.min(7, Math.max(0, daysUntil(item.expires_at))),
    }))
    .sort((a, b) => a.expires_at.localeCompare(b.expires_at));
  const busy = state.jobs.filter((job) => job.device.id === device.id && isActive(job)).length;
  const next = items[0];
  return (
    <Link
      to={device.ready || items.length ? `/devices/${device.id}` : `/devices/${device.id}/setup`}
      className={`lane ${device.online ? '' : 'is-away'}`}
    >
      <span className="lane-name">
        <strong>{device.name}</strong>
        <small className={device.online ? 'is-good' : ''}>
          {busy ? `${busy} running` : deviceLine(device)}
        </small>
        <small>
          {!items.length
            ? 'No apps yet'
            : `${plural(items.length, 'app')}, first due ${onDay(next.expires_at)}`}
        </small>
      </span>
      <span className="lane-days">
        {Array.from({ length: 8 }, (_, index) => (
          <span key={index} className={`lane-day ${index <= 2 ? 'is-near' : ''}`}>
            {items
              .filter((item) => item.day === index)
              .map((item) => (
                <AppIcon
                  key={item.app_id}
                  name={item.app?.name ?? 'App'}
                  src={item.app?.icon_url ?? null}
                  size="var(--lane-icon)"
                />
              ))}
          </span>
        ))}
      </span>
      <Icon name="right" />
    </Link>
  );
}
