import { useEffect, useState } from 'react';
import { AppIcon } from '../components/app-icon';
import { Icon } from '../components/icon';
import { focusOf, JobProgress, useLiveProgress } from '../components/progress';
import { Empty, PageHead, useTitle } from '../components/shell';
import { api } from '../lib/api';
import { clock, dayTitle } from '../lib/format';
import { jobTitle, jobVerb } from '../lib/status';
import { cancelJob, isActive, refresh, retryJob, useAppState, useLight } from '../lib/store';
import type { Job, Notice } from '../lib/types';

export const outcomes: Record<Job['status'], string> = {
  waiting: 'Waiting',
  running: 'Running',
  succeeded: 'Done',
  failed: 'Did not work',
  needs_review: 'Check the phone',
  cancelled: 'Cancelled',
};

function groupByDay<T>(items: T[], date: (item: T) => string) {
  const groups: { title: string; items: T[] }[] = [];
  for (const item of items) {
    const title = dayTitle(date(item));
    const last = groups.at(-1);
    if (last?.title === title) last.items.push(item);
    else groups.push({ title, items: [item] });
  }
  return groups;
}

export function ActivityPage() {
  useTitle('Activity');
  const state = useAppState();
  const active = state.jobs.filter(isActive);
  const past = state.jobs.filter((job) => !isActive(job));
  useLight(active[0]?.app?.icon_url);

  // What was new when the page opened stays marked until it is left.
  const [fresh] = useState(
    () => new Set(state.notifications.filter((item) => !item.read).map((item) => item.id)),
  );
  useEffect(() => {
    if (fresh.size) void api('POST', '/notifications/read').then(refresh, () => null);
  }, [fresh]);

  if (!state.jobs.length && !state.notifications.length)
    return (
      <>
        <PageHead title="Activity" />
        <Empty
          title="Nothing has happened yet"
          text="Installs, updates and renewals are listed here with their result."
        />
      </>
    );
  return (
    <>
      <PageHead title="Activity" />
      {active.length > 0 && (
        <div className="running">
          {active.map((job) => (
            <Running key={job.id} job={job} />
          ))}
        </div>
      )}
      <div className="activity">
        <section aria-label="Requests">
          {groupByDay(past, (job) => job.finished_at ?? job.updated_at).map((group) => (
            <div key={group.title} className="day">
              <h2>{group.title}</h2>
              <div className="panel glass is-list">
                {group.items.map((job) => (
                  <Past key={job.id} job={job} />
                ))}
              </div>
            </div>
          ))}
          {!past.length && <p className="panel-text">Finished requests are listed here.</p>}
        </section>
        <aside aria-label="Notices">
          <h2>Notices</h2>
          {state.notifications.length ? (
            <div className="panel glass is-list">
              {state.notifications.slice(0, 20).map((item) => (
                <NoticeLine key={item.id} item={item} fresh={fresh.has(item.id)} />
              ))}
            </div>
          ) : (
            <p className="panel-text">Renewal reminders and problems are listed here.</p>
          )}
        </aside>
      </div>
    </>
  );
}

function Running({ job }: { job: Job }) {
  const live = useLiveProgress(job);
  return (
    <article className="running-item">
      {job.app ? (
        <AppIcon
          name={job.app.name}
          src={job.app.icon_url}
          size={88}
          focus={focusOf(job, live)}
          className="is-raised"
        />
      ) : (
        <span className="line-mark is-large">
          <Icon name="phone" size={32} />
        </span>
      )}
      <div>
        <h2>
          {job.app?.name ?? job.device.name}
          <small>{job.app ? `${jobVerb(job)} on ${job.device.name}` : 'Connection check'}</small>
        </h2>
        <JobProgress job={job} live={live} />
      </div>
      {job.can_cancel && (
        <button type="button" className="btn glass" onClick={() => void cancelJob(job)}>
          Cancel
        </button>
      )}
    </article>
  );
}

function Past({ job }: { job: Job }) {
  const trouble = job.status === 'failed' || job.status === 'needs_review';
  return (
    <div className="line">
      {job.app ? (
        <AppIcon name={job.app.name} src={job.app.icon_url} size={44} />
      ) : (
        <span className="line-mark">
          <Icon name="phone" />
        </span>
      )}
      <span>
        <strong>{jobTitle(job)}</strong>
        <small>
          {job.device.name}, {clock(job.finished_at ?? job.updated_at)}
        </small>
        {trouble && <small className="line-message">{job.message}</small>}
      </span>
      <span className="line-end">
        <small className={trouble ? 'is-low' : job.status === 'succeeded' ? 'is-good' : ''}>
          {outcomes[job.status]}
        </small>
        {job.can_retry && trouble && (
          <button
            type="button"
            className="btn soft"
            onClick={() => void retryJob(job, job.status === 'needs_review')}
          >
            {job.status === 'needs_review' ? 'I checked, try again' : 'Try again'}
          </button>
        )}
      </span>
    </div>
  );
}

function NoticeLine({ item, fresh }: { item: Notice; fresh: boolean }) {
  return (
    <div className="line">
      <span>
        <strong>
          {item.title}
          {fresh && (
            <em className="dot unread">
              <span className="sr">New</span>
            </em>
          )}
        </strong>
        <small>{item.detail}</small>
        <small>
          {dayTitle(item.created_at)}, {clock(item.created_at)}
        </small>
      </span>
    </div>
  );
}
