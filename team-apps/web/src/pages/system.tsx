import { useEffect, useState } from 'react';
import { AppIcon } from '../components/app-icon';
import { Icon } from '../components/icon';
import { PageHead, useTitle } from '../components/shell';
import { api } from '../lib/api';
import { ago, megabytes, plural } from '../lib/format';
import { deviceLine, jobTitle, phaseText } from '../lib/status';
import { attempt, isActive, toast, useAppState, useLight } from '../lib/store';
import type { Runtime } from '../lib/types';
import { outcomes } from './activity';

export function SystemPage() {
  useTitle('System');
  const state = useAppState();
  useLight(null);
  const [runtime, setRuntime] = useState<Runtime | null>(null);
  const [testing, setTesting] = useState(false);

  useEffect(() => {
    let live = true;
    const load = () =>
      api<Runtime>('GET', '/admin/runtime').then(
        (value) => live && setRuntime(value),
        () => null,
      );
    void load();
    const timer = setInterval(() => !document.hidden && void load(), 5000);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, []);

  async function test() {
    setTesting(true);
    const result = await attempt(() =>
      api<{ ok: boolean; message: string }>('POST', '/admin/runtime/probe'),
    );
    if (result) toast(result.message, result.ok ? 'plain' : 'attention');
    setTesting(false);
  }

  const service = runtime?.service ?? state.service;
  const parts = [
    {
      name: 'Signing',
      good: service.signing.online,
      text: service.signing.online
        ? 'Ready'
        : service.signing.configured
          ? 'Not answering'
          : 'Not set up',
    },
    {
      name: service.network.mode === 'wifi' ? 'Wi-Fi' : 'VPN',
      good: service.network.online,
      text: service.network.online
        ? 'Ready'
        : service.network.configured
          ? 'Not answering'
          : 'Not set up',
    },
    {
      name: 'Email',
      good: service.mail.configured,
      text: service.mail.configured ? 'Ready' : 'Not set up',
    },
  ];
  const counts = runtime?.counts;
  return (
    <>
      <PageHead title="System">
        <button type="button" className="btn glass" disabled={testing} onClick={() => void test()}>
          {testing ? 'Testing' : 'Test signing'}
        </button>
      </PageHead>
      <section className="services" aria-label="Services">
        {parts.map((part) => (
          <div key={part.name} className={`service glass ${part.good ? 'is-up' : ''}`}>
            <h2>{part.name}</h2>
            <strong>{part.text}</strong>
          </div>
        ))}
      </section>
      {!service.signing.online && <p className="aside is-under">{service.signing.message}</p>}
      {counts && (
        <p className="summary num">
          {plural(counts.members, 'person', 'people')}, {plural(counts.devices, 'iPhone')} with{' '}
          {counts.devices_online} connected, {plural(counts.apps, 'app')}.{' '}
          {megabytes(runtime.storage.bytes)} in {plural(runtime.storage.files, 'file')}.
          {counts.failed_jobs_24h > 0 &&
            ` ${plural(counts.failed_jobs_24h, 'request')} did not work in the last day.`}
        </p>
      )}
      <div className="columns">
        <section className="panel glass is-list">
          <h2>Requests</h2>
          {runtime && !runtime.jobs.length && <p className="panel-text">No requests yet.</p>}
          {runtime?.jobs.slice(0, 30).map((job) => (
            <div key={job.id} className="line">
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
                  {job.owner}, {job.device.name}
                </small>
                {(job.status === 'failed' || job.status === 'needs_review') && (
                  <small className="line-message">{job.message}</small>
                )}
              </span>
              <span className="line-end">
                <small
                  className={`num ${job.status === 'succeeded' ? 'is-good' : isActive(job) || job.status === 'cancelled' ? '' : 'is-low'}`}
                >
                  {job.progress
                    ? `${Math.floor(job.progress.percent)}%`
                    : isActive(job)
                      ? phaseText(job)
                      : outcomes[job.status]}
                </small>
                <small>{ago(job.finished_at ?? job.updated_at)}</small>
              </span>
            </div>
          ))}
        </section>
        <section className="panel glass is-list">
          <h2>iPhones</h2>
          {runtime && !runtime.devices.length && (
            <p className="panel-text">No iPhone has been added yet.</p>
          )}
          {runtime?.devices.map((device) => (
            <div key={device.id} className={`line ${device.online ? '' : 'is-away'}`}>
              <span>
                <strong>{device.name}</strong>
                <small>
                  {device.owner}
                  {device.ios_version ? `, iOS ${device.ios_version}` : ''}
                </small>
                {device.last_error && <small className="line-message">{device.last_error}</small>}
              </span>
              <span className="line-end">
                <small className={device.online ? 'is-good' : ''}>{deviceLine(device)}</small>
                <small>
                  {device.last_seen_at ? `seen ${ago(device.last_seen_at)}` : 'never seen'}
                </small>
              </span>
            </div>
          ))}
        </section>
      </div>
    </>
  );
}
