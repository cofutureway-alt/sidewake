import { useDeferredValue, useState } from 'react';
import { AppIcon } from '../components/app-icon';
import { Choice } from '../components/form';
import { Icon } from '../components/icon';
import { Bar, focusOf, useLiveProgress } from '../components/progress';
import { Empty, PageHead, useTitle } from '../components/shell';
import { VersionRow } from '../components/version-row';
import { useArt } from '../lib/art';
import { megabytes, timeLeft, transferred } from '../lib/format';
import { Link, navigate } from '../lib/router';
import {
  byUrgency,
  describe,
  jobVerb,
  nextAction,
  phaseText,
  shortStatus,
  statusOf,
} from '../lib/status';
import type { AppStatus } from '../lib/status';
import { install, renew, useAppState, useLight, usePhone } from '../lib/store';
import { categories } from '../lib/types';
import type { Category } from '../lib/types';

type Filter = 'All' | Category;

export function AppsPage() {
  useTitle('Apps');
  const state = useAppState();
  const phone = usePhone();
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<Filter>('All');
  const words = useDeferredValue(query.trim().toLowerCase());
  const admin = state.user.role === 'admin';

  const all = state.apps.map((app) => statusOf(app, phone, state));
  const shown = all
    .filter(({ app }) => filter === 'All' || app.category === filter)
    .filter(({ app }) => `${app.name} ${app.subtitle} ${app.bundle}`.toLowerCase().includes(words))
    .sort(
      (a, b) =>
        Number(!!b.job) - Number(!!a.job) ||
        Number(b.update) - Number(a.update) ||
        Number(b.app.featured) - Number(a.app.featured) ||
        byUrgency(a, b),
    );
  // The large tile goes to the first app that is not busy; busy ones have their own.
  const lead = words ? null : (shown.find((item) => !item.job && item.app.latest) ?? null);
  const order = lead ? [lead, ...shown.filter((item) => item !== lead)] : shown;
  const [lit, setLit] = useState<string | null>(null);
  useLight(
    all.find((item) => item.app.id === lit)?.app.icon_url ??
      lead?.app.icon_url ??
      shown[0]?.app.icon_url,
  );

  const used = categories.filter((category) => state.apps.some((app) => app.category === category));

  return (
    <>
      <PageHead title="Apps">
        <label className="search glass">
          <Icon name="search" />
          <span className="sr">Search apps</span>
          <input
            type="search"
            placeholder="Search apps"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </label>
        {admin && (
          <Link to="/apps/new" className="btn glass">
            <Icon name="plus" />
            Add app
          </Link>
        )}
      </PageHead>
      {used.length > 1 && (
        <div className="filters">
          <Choice
            label="Category"
            hideLabel
            value={filter}
            change={setFilter}
            options={(['All', ...used] as Filter[]).map((value) => ({ value, text: value }))}
          />
        </div>
      )}
      {!state.apps.length ? (
        <Empty
          title="The library is empty"
          text={
            admin
              ? 'Paste a download link or choose an IPA file. The name, icon and version are read from it.'
              : 'Apps show up here as soon as your administrator adds them.'
          }
        >
          {admin && (
            <Link to="/apps/new" className="btn main">
              Add the first app
            </Link>
          )}
        </Empty>
      ) : !shown.length ? (
        <Empty title="No app matches" text="Try another word or look in all categories.">
          <button
            type="button"
            className="btn main"
            onClick={() => {
              setQuery('');
              setFilter('All');
            }}
          >
            Show all apps
          </button>
        </Empty>
      ) : (
        <div className="mosaic">
          {order.map((item) => (
            <Tile
              key={item.app.id}
              status={item}
              kind={item === lead ? 'lead' : item.job?.progress ? 'work' : 'plain'}
              light={() => setLit(item.app.id)}
            />
          ))}
        </div>
      )}
    </>
  );
}

function Tile({
  status,
  kind,
  light,
}: {
  status: AppStatus;
  kind: 'lead' | 'work' | 'plain';
  light: () => void;
}) {
  const { app, job, phone, installation } = status;
  // The large card has words right on its colours, so those stay deeper.
  const art = useArt(app.icon_url, kind === 'lead' ? 0.17 : undefined);
  const live = useLiveProgress(job);
  const open = `/apps/${app.id}`;
  return (
    <article className={`tile is-${kind}`} onPointerEnter={light} onFocus={light}>
      <div className="tile-art" aria-hidden="true">
        {art && <img src={art} alt="" />}
      </div>
      <Link to={open} className="tile-open" aria-label={`Open ${app.name}`}>
        <AppIcon
          name={app.name}
          src={app.icon_url}
          size="var(--tile-icon)"
          focus={focusOf(job, live)}
          className="is-raised"
        />
      </Link>
      {kind === 'lead' && (
        <>
          <div className="tile-words">
            <h2>{app.name}</h2>
            <p>{describe(status)}</p>
            <MainButton status={status} full />
          </div>
          <div className="tile-foot glass is-list">
            {app.versions.slice(0, 3).map((version) => (
              <VersionRow
                key={version.id}
                app={app}
                version={version}
                phone={phone}
                installation={installation}
                busy={!!job}
              />
            ))}
            {app.versions.length > 3 && (
              <Link to={open} className="more-versions">
                All {app.versions.length} versions
              </Link>
            )}
          </div>
        </>
      )}
      {kind === 'work' && (
        <>
          <div className="tile-count num">{Math.floor(live.percent)}%</div>
          <div className="tile-foot glass is-work">
            <div>
              <h2>{app.name}</h2>
              <p className="num">
                {phaseText(job!)}
                {job!.phase === 'sending' && live.sent !== null && (
                  <span>, {transferred(live.sent, job!.progress!.bytes_total)}</span>
                )}
              </p>
            </div>
            <span className="num">{timeLeft(job!.progress!.eta_seconds) ?? jobVerb(job!)}</span>
            <Bar value={live.percent} label={`${jobVerb(job!)} ${app.name}`} />
          </div>
        </>
      )}
      {kind === 'plain' && (
        <div className="tile-foot glass">
          <h2>{app.name}</h2>
          <p className="num">
            {job
              ? phaseText(job)
              : installation
                ? shortStatus(status)
                : [app.latest?.version, megabytes(app.latest?.size ?? null)]
                    .filter(Boolean)
                    .join(', ') || 'No version yet'}
          </p>
          {!job && <MainButton status={status} />}
        </div>
      )}
    </article>
  );
}

function MainButton({ status, full }: { status: AppStatus; full?: boolean }) {
  const { app, phone } = status;
  const action = nextAction(status);
  if (!phone)
    return (
      <Link to="/devices/new" className="btn main">
        Add iPhone
      </Link>
    );
  if (!action)
    return (
      <Link to={`/apps/${app.id}`} className="btn soft">
        Open
      </Link>
    );
  return (
    <button
      type="button"
      className="btn main"
      onClick={() => {
        if (!phone.ready && action.kind === 'install')
          return navigate(`/devices/${phone.id}/setup`);
        void (action.kind === 'renew' ? renew(app.id, phone) : install(app, phone));
      }}
    >
      {full && status.update ? `Update to ${app.latest!.version}` : action.label}
    </button>
  );
}
