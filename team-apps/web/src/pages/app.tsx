import { useEffect, useRef, useState } from 'react';
import { AppIcon } from '../components/app-icon';
import { Choice, Field, FormError, Switch, TextArea, useSubmit } from '../components/form';
import { Confirm, Dialog, Menu } from '../components/overlay';
import { focusOf, JobProgress, useLiveProgress } from '../components/progress';
import { useTitle } from '../components/shell';
import { VersionRow } from '../components/version-row';
import { Week } from '../components/week';
import { api } from '../lib/api';
import { megabytes, plural, shortDate } from '../lib/format';
import { Link, navigate } from '../lib/router';
import { deviceLine, describe, nextAction, shortStatus, statusOf } from '../lib/status';
import {
  attempt,
  cancelJob,
  install,
  refresh,
  renew,
  retryJob,
  selectPhone,
  setAutoRenew,
  toast,
  useAppState,
  useLight,
  usePhone,
} from '../lib/store';
import { categories } from '../lib/types';
import type { App, Category, Version } from '../lib/types';
import { nameSize } from './home';
import { NotFoundPage } from './not-found';

/* An administrator also sees hidden apps and hidden versions. */
function useManagedApp(id: string) {
  const state = useAppState();
  const admin = state.user.role === 'admin';
  const visible = state.apps.find((app) => app.id === id) ?? null;
  const [managed, setManaged] = useState<App | null | undefined>(admin ? undefined : null);
  const stamp = visible?.updated_at;
  useEffect(() => {
    if (!admin) return;
    let live = true;
    void api<{ apps: App[] }>('GET', '/admin/apps')
      .then(({ apps }) => live && setManaged(apps.find((app) => app.id === id) ?? null))
      .catch(() => live && setManaged(null));
    return () => {
      live = false;
    };
  }, [admin, id, stamp]);
  return { app: managed ?? visible, loading: managed === undefined && !visible, admin, setManaged };
}

type Sheet =
  | { kind: 'edit' }
  | { kind: 'remove' }
  | { kind: 'version'; version: Version }
  | { kind: 'remove-version'; version: Version };

export function AppPage({ id }: { id: string }) {
  const state = useAppState();
  const phone = usePhone();
  const { app, loading, admin, setManaged } = useManagedApp(id);
  const [sheet, setSheet] = useState<Sheet | null>(null);
  const [all, setAll] = useState(false);
  useTitle(app?.name ?? 'App');
  useLight(app?.icon_url);
  const status = app ? statusOf(app, phone, state) : null;
  const live = useLiveProgress(status?.job ?? null);

  if (!app || !status) return loading ? null : <NotFoundPage />;
  const { installation, job, last } = status;
  const action = nextAction(status);
  const versions = all ? app.versions : app.versions.slice(0, 6);
  const others = state.devices.filter((device) => device.id !== phone?.id);

  async function change(path: string, method: 'PATCH' | 'DELETE', body?: unknown) {
    const result = await attempt(() => api<{ app: App }>(method, `/admin/apps/${id}${path}`, body));
    if (result?.app) setManaged(result.app);
    await refresh();
    return result;
  }

  return (
    <div className="app-page">
      <section className="app-main">
        <AppIcon
          name={app.name}
          src={app.icon_url}
          size="var(--hero-icon)"
          focus={focusOf(job, live)}
          morph
          className="is-raised"
        />
        <h1 style={nameSize(app.name)}>{app.name}</h1>
        <p className="say">{app.subtitle || app.description || app.category}</p>
        {!app.published && <p className="tag">Hidden from the team</p>}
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
          ) : !phone ? (
            <Link to="/devices/new" className="btn main big">
              Add iPhone
            </Link>
          ) : !phone.ready && !installation ? (
            <Link to={`/devices/${phone.id}/setup`} className="btn main big">
              Finish {phone.name}
            </Link>
          ) : (
            action && (
              <button
                type="button"
                className="btn main big"
                onClick={() =>
                  void (action.kind === 'renew' ? renew(app.id, phone) : install(app, phone))
                }
              >
                {status.update ? `Update to ${app.latest!.version}` : action.label}
              </button>
            )
          )}
          {admin && (
            <Menu label="Manage app" icon="more" align="start">
              {(close) => (
                <>
                  <Link to={`/apps/new?app=${app.id}`} onClick={close}>
                    Add a version
                  </Link>
                  <button type="button" onClick={() => (close(), setSheet({ kind: 'edit' }))}>
                    Edit details
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      close();
                      void change('', 'PATCH', { published: !app.published });
                    }}
                  >
                    {app.published ? 'Hide from the team' : 'Publish to the team'}
                  </button>
                  <button type="button" onClick={() => (close(), setSheet({ kind: 'remove' }))}>
                    Remove from library
                  </button>
                </>
              )}
            </Menu>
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
        {app.description && app.subtitle && <p className="app-about">{app.description}</p>}
        <dl className="facts">
          <div>
            <dt>Bundle</dt>
            <dd className="mono">{app.bundle}</dd>
          </div>
          {app.latest?.min_ios && (
            <div>
              <dt>Needs</dt>
              <dd>iOS {app.latest.min_ios} or later</dd>
            </div>
          )}
          {app.latest?.size && (
            <div>
              <dt>Size</dt>
              <dd className="num">{megabytes(app.latest.size)}</dd>
            </div>
          )}
          {!!app.latest?.extensions.length && (
            <div>
              <dt>Extensions</dt>
              <dd>{app.latest.extensions.join(', ')}</dd>
            </div>
          )}
        </dl>
      </section>

      <div className="app-side">
        {phone && (
          <section className="panel glass">
            <h2>On {phone.name}</h2>
            <p className="panel-text">{describe({ ...status, last: null })}</p>
            {installation && (
              <Switch
                label="Renew automatically"
                hint="Three days before the signature ends, while the phone is reachable."
                checked={installation.auto_renew}
                change={(value) => void setAutoRenew(installation, value)}
              />
            )}
            {installation && !action && !job && (
              <button type="button" className="btn soft" onClick={() => void renew(app.id, phone)}>
                Renew now
              </button>
            )}
          </section>
        )}

        <section className="panel glass">
          <h2>
            Versions
            {admin && (
              <Link to={`/apps/new?app=${app.id}`} className="btn soft">
                Add version
              </Link>
            )}
          </h2>
          {!app.versions.length && <p className="panel-text">No version has been added yet.</p>}
          <div className="version-list">
            {versions.map((version) => (
              <div key={version.id} className="version-line">
                <VersionRow
                  app={app}
                  version={version}
                  phone={phone}
                  installation={installation}
                  busy={!!job}
                />
                {admin && (
                  <Menu label={`Manage version ${version.version}`} icon="more">
                    {(close) => (
                      <>
                        <button
                          type="button"
                          onClick={() => (close(), setSheet({ kind: 'version', version }))}
                        >
                          Edit notes
                        </button>
                        {!version.is_latest && version.published && (
                          <button
                            type="button"
                            onClick={() => {
                              close();
                              void change('', 'PATCH', { latest_version_id: version.id });
                            }}
                          >
                            Make it the latest
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => {
                            close();
                            void change(`/versions/${version.id}`, 'PATCH', {
                              published: !version.published,
                            });
                          }}
                        >
                          {version.published ? 'Hide from the team' : 'Publish'}
                        </button>
                        <button
                          type="button"
                          onClick={() => (close(), setSheet({ kind: 'remove-version', version }))}
                        >
                          Delete version
                        </button>
                      </>
                    )}
                  </Menu>
                )}
                {!version.published && <span className="tag">Hidden</span>}
              </div>
            ))}
          </div>
          {app.versions.length > versions.length && (
            <button type="button" className="btn soft" onClick={() => setAll(true)}>
              Show all {app.versions.length} versions
            </button>
          )}
        </section>

        {others.length > 0 && (
          <section className="panel glass">
            <h2>Your other iPhones</h2>
            {others.map((device) => {
              const there = statusOf(app, device, state);
              return (
                <button
                  key={device.id}
                  type="button"
                  className="line-btn"
                  onClick={() => {
                    selectPhone(device.id);
                    scrollTo({ top: 0, behavior: 'smooth' });
                  }}
                >
                  <span>
                    <strong>{device.name}</strong>
                    <small>
                      {there.installation
                        ? `Version ${there.installation.version}. ${shortStatus(there)}`
                        : deviceLine(device)}
                    </small>
                  </span>
                  {there.installation ? (
                    <Week days={there.days!} expired={there.expired} />
                  ) : (
                    <small>Not installed</small>
                  )}
                </button>
              );
            })}
          </section>
        )}
      </div>

      {sheet?.kind === 'edit' && (
        <EditDetails
          app={app}
          close={() => setSheet(null)}
          saved={(next) => {
            setManaged(next);
            void refresh();
          }}
        />
      )}
      {sheet?.kind === 'version' && (
        <Dialog title={`Version ${sheet.version.version}`} close={() => setSheet(null)}>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              const notes = String(new FormData(event.currentTarget).get('notes') ?? '');
              void change(`/versions/${sheet.version.id}`, 'PATCH', { notes }).then(() =>
                setSheet(null),
              );
            }}
          >
            <TextArea
              label="What changed"
              name="notes"
              defaultValue={sheet.version.notes}
              maxLength={600}
              autoFocus
            />
            <p className="hint">
              Added {shortDate(sheet.version.created_at)}
              {sheet.version.build ? `, build ${sheet.version.build}` : ''}
            </p>
            <div className="row end">
              <button type="button" className="btn quiet" onClick={() => setSheet(null)}>
                Cancel
              </button>
              <button className="btn main">Save notes</button>
            </div>
          </form>
        </Dialog>
      )}
      {sheet?.kind === 'remove-version' && (
        <Confirm
          title={`Delete version ${sheet.version.version}`}
          text="The file is removed from the server and nobody can install this version again. Phones that already have it keep it."
          action="Delete version"
          run={() => change(`/versions/${sheet.version.id}`, 'DELETE')}
          close={() => setSheet(null)}
        />
      )}
      {sheet?.kind === 'remove' && (
        <Confirm
          title={`Remove ${app.name}`}
          text={`The app and ${plural(app.versions.length, 'version')} are removed from the library. Phones keep the app until its signature ends.`}
          action="Remove app"
          run={async () => {
            const done = await attempt(() => api('DELETE', `/admin/apps/${id}`));
            if (!done) return;
            toast(`${app.name} was removed from the library.`);
            navigate('/apps', { replace: true });
            await refresh();
          }}
          close={() => setSheet(null)}
        />
      )}
    </div>
  );
}

function EditDetails({
  app,
  close,
  saved,
}: {
  app: App;
  close: () => void;
  saved: (app: App) => void;
}) {
  const [category, setCategory] = useState<Category>(app.category);
  const [featured, setFeatured] = useState(app.featured);
  const [icon, setIcon] = useState(app.icon_url);
  const picker = useRef<HTMLInputElement>(null);
  const form = useSubmit(async (data) => {
    const result = await api<{ app: App }>('PATCH', `/admin/apps/${app.id}`, {
      name: data.get('name'),
      subtitle: data.get('subtitle'),
      description: data.get('description'),
      category,
      featured,
    });
    saved(result.app);
    close();
  });
  async function changeIcon(file: File | null) {
    const body = new FormData();
    if (file) body.append('icon', file);
    const result = await attempt(() =>
      api<{ app: App }>(
        file ? 'PUT' : 'DELETE',
        `/admin/apps/${app.id}/icon`,
        file ? body : undefined,
      ),
    );
    if (result) {
      setIcon(result.app.icon_url);
      saved(result.app);
    }
  }
  return (
    <Dialog title="Edit details" close={close}>
      <form onSubmit={form.submit}>
        <div className="icon-edit">
          <AppIcon name={app.name} src={icon} size={88} />
          <div className="row">
            <button type="button" className="btn soft" onClick={() => picker.current?.click()}>
              Change icon
            </button>
            <button type="button" className="btn quiet" onClick={() => void changeIcon(null)}>
              Use the one in the IPA
            </button>
          </div>
          <input
            ref={picker}
            type="file"
            hidden
            accept="image/png,image/jpeg,image/webp"
            onChange={(event) => event.target.files?.[0] && void changeIcon(event.target.files[0])}
          />
        </div>
        <Field label="Name" name="name" defaultValue={app.name} required maxLength={60} />
        <Field label="Short line" name="subtitle" defaultValue={app.subtitle} maxLength={90} />
        <TextArea
          label="Description"
          name="description"
          defaultValue={app.description}
          maxLength={2000}
        />
        <Choice
          label="Category"
          value={category}
          change={setCategory}
          options={categories.map((value) => ({ value, text: value }))}
        />
        <Switch label="Feature on the Apps page" checked={featured} change={setFeatured} />
        <FormError text={form.error} />
        <div className="row end">
          <button type="button" className="btn quiet" onClick={close}>
            Cancel
          </button>
          <button className="btn main" disabled={form.busy}>
            Save details
          </button>
        </div>
      </form>
    </Dialog>
  );
}
