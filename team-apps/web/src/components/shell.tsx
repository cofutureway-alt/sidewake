import { useEffect } from 'react';
import type { ReactNode } from 'react';
import { Link, navigate, usePath } from '../lib/router';
import { isActive, leave, selectPhone, useAppState, usePhone } from '../lib/store';
import { deviceLine } from '../lib/status';
import { Icon } from './icon';
import type { IconName } from './icon';
import { Menu } from './overlay';

const places: { to: string; text: string; icon: IconName }[] = [
  { to: '/', text: 'Home', icon: 'home' },
  { to: '/apps', text: 'Apps', icon: 'apps' },
  { to: '/devices', text: 'Devices', icon: 'phone' },
  { to: '/activity', text: 'Activity', icon: 'activity' },
];

export function Shell({ children }: { children: ReactNode }) {
  const path = usePath();
  const state = useAppState();
  const active = state.jobs.filter(isActive).length;
  const section = (to: string) => (to === '/' ? path === '/' : path.startsWith(to));
  return (
    <div className="room">
      <a className="skip" href="#main">
        Skip to content
      </a>
      <header className="top-bar">
        <Link to="/" className="logo" aria-label="Sidewake home">
          <picture>
            <source media="(max-width: 760px)" srcSet="/brand/mark-dark.svg" />
            <img src="/brand/horizontal-dark.svg" alt="Sidewake" />
          </picture>
        </Link>
        <nav className="tabs glass floating" aria-label="Main">
          {places.map((place) => {
            const here = section(place.to);
            const news =
              place.to === '/activity' && !here && (active ? 'work' : state.unread ? 'unread' : '');
            return (
              <Link
                key={place.to}
                to={place.to}
                className={here ? 'cur' : ''}
                aria-current={here ? 'page' : undefined}
              >
                {here && <i className="tab-light" aria-hidden="true" />}
                <Icon name={place.icon} />
                <span>{place.text}</span>
                {news && (
                  <em className={`dot ${news}`}>
                    <span className="sr">
                      {news === 'work' ? `${active} running` : `${state.unread} unread`}
                    </span>
                  </em>
                )}
              </Link>
            );
          })}
        </nav>
        <div className="top-end">
          <PhoneMenu />
          <PersonMenu />
        </div>
      </header>
      <main id="main" tabIndex={-1}>
        {children}
      </main>
    </div>
  );
}

/* Home and Apps are about one phone. This picks which one. */
function PhoneMenu() {
  const path = usePath();
  const state = useAppState();
  const phone = usePhone();
  const useful = path === '/' || (path.startsWith('/apps') && path !== '/apps/new');
  if (!phone || !useful) return null;
  return (
    <Menu label="Choose an iPhone" icon="phone" text={phone.name} className="phone-menu">
      {(close) => (
        <>
          {state.devices.map((device) => (
            <button
              key={device.id}
              type="button"
              aria-pressed={device.id === phone.id}
              onClick={() => {
                selectPhone(device.id);
                close();
              }}
            >
              <strong>{device.name}</strong>
              <small>{deviceLine(device)}</small>
            </button>
          ))}
          <Link to="/devices/new" onClick={close}>
            Add iPhone
          </Link>
        </>
      )}
    </Menu>
  );
}

function PersonMenu() {
  const { user } = useAppState();
  const first = user.name.split(' ')[0];
  return (
    <Menu label={`Account of ${user.name}`} icon="person" className="person-menu">
      {(close) => (
        <>
          <p>
            <strong>{first}</strong>
            <small>{user.email}</small>
          </p>
          <Link to="/account" onClick={close}>
            Account
          </Link>
          {user.role === 'admin' && (
            <>
              <Link to="/team" onClick={close}>
                Team
              </Link>
              <Link to="/system" onClick={close}>
                System
              </Link>
            </>
          )}
          <button
            type="button"
            onClick={() => {
              close();
              navigate('/');
              void leave();
            }}
          >
            Sign out
          </button>
        </>
      )}
    </Menu>
  );
}

export function useTitle(title: string) {
  useEffect(() => {
    document.title = title === 'Home' ? 'Sidewake' : `${title} | Sidewake`;
  }, [title]);
}

export function PageHead({
  title,
  text,
  children,
}: {
  title: string;
  text?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className="page-head">
      <div>
        <h1>{title}</h1>
        {text && <p>{text}</p>}
      </div>
      {children && <div className="row">{children}</div>}
    </div>
  );
}

export function Empty({
  title,
  text,
  children,
}: {
  title: string;
  text: string;
  children?: ReactNode;
}) {
  return (
    <div className="empty">
      <h2>{title}</h2>
      <p>{text}</p>
      {children && <div className="row">{children}</div>}
    </div>
  );
}
