import { useEffect } from 'react';
import type { ReactNode } from 'react';
import { Light } from './components/light';
import { Toasts } from './components/overlay';
import { Shell } from './components/shell';
import { match, usePath } from './lib/router';
import { loadSession, useLiveData, useStore } from './lib/store';
import { AccountPage } from './pages/account';
import { ActivityPage } from './pages/activity';
import { AddAppPage } from './pages/add-app';
import { AppPage } from './pages/app';
import { AppsPage } from './pages/apps';
import { DevicePage } from './pages/device';
import { DevicesPage } from './pages/devices';
import { HomePage } from './pages/home';
import { NotFoundPage } from './pages/not-found';
import { ResetPasswordPage } from './pages/reset-password';
import { SetupPhonePage } from './pages/setup-phone';
import { SignInPage } from './pages/sign-in';
import { SystemPage } from './pages/system';
import { TeamPage } from './pages/team';

type Params = Record<string, string>;
type Route = { path: string; page: (params: Params) => ReactNode; admin?: boolean; dim?: boolean };

const routes: Route[] = [
  { path: '/', page: () => <HomePage /> },
  { path: '/apps', page: () => <AppsPage /> },
  { path: '/apps/new', page: () => <AddAppPage />, admin: true },
  { path: '/apps/:id', page: ({ id }) => <AppPage key={id} id={id} /> },
  { path: '/devices', page: () => <DevicesPage />, dim: true },
  { path: '/devices/new', page: () => <SetupPhonePage id={null} />, dim: true },
  { path: '/devices/:id', page: ({ id }) => <DevicePage key={id} id={id} />, dim: true },
  { path: '/devices/:id/setup', page: ({ id }) => <SetupPhonePage id={id} />, dim: true },
  { path: '/activity', page: () => <ActivityPage />, dim: true },
  { path: '/account', page: () => <AccountPage />, dim: true },
  { path: '/team', page: () => <TeamPage />, admin: true, dim: true },
  { path: '/system', page: () => <SystemPage />, admin: true, dim: true },
];

function find(path: string, admin: boolean) {
  for (const route of routes) {
    const params = match(route.path, path);
    if (params) return route.admin && !admin ? null : { route, params };
  }
  return null;
}

export function Root() {
  const path = usePath();
  const session = useStore((value) => value.session);
  const state = useStore((value) => value.state);
  const error = useStore((value) => value.error);
  useLiveData();
  useEffect(() => void loadSession(), []);

  if (path === '/reset-password') return <ResetPasswordPage />;
  if (!state) {
    if (session && !session.user) return <SignInPage />;
    return <Opening error={error} />;
  }
  const found = find(path, state.user.role === 'admin');
  return (
    <>
      <Light dim={found?.route.dim ?? false} />
      <Shell>{found ? found.route.page(found.params) : <NotFoundPage />}</Shell>
      <Toasts />
    </>
  );
}

function Opening({ error }: { error: string | null }) {
  return (
    <main className="opening">
      <img src="/brand/mark-dark.svg" alt="Sidewake" width={72} height={72} />
      {error && (
        <>
          <p role="alert">{error}</p>
          <button type="button" className="btn main" onClick={() => void loadSession()}>
            Try again
          </button>
        </>
      )}
    </main>
  );
}
