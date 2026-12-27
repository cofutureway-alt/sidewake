import { useEffect, useRef, useState } from 'react';
import { timeLeft, transferred } from '../lib/format';
import { phaseText } from '../lib/status';
import type { Job } from '../lib/types';

type Live = { percent: number; sent: number | null };

/* The server reports about once a second. In between, the shown values glide
   towards the reported ones, so the number is always moving and never jumps. */
export function useLiveProgress(job: Job | null): Live {
  const progress = job?.progress ?? null;
  const goal = useRef<Live>({ percent: 0, sent: null });
  const [shown, setShown] = useState<Live>(() => ({
    percent: progress?.percent ?? 0,
    sent: progress?.bytes_sent ?? null,
  }));
  goal.current = { percent: progress?.percent ?? 0, sent: progress?.bytes_sent ?? null };
  const active = !!progress;
  const id = job?.id;

  useEffect(() => {
    setShown({ ...goal.current });
    if (!active) return;
    const timer = setInterval(() => {
      setShown((now) => {
        const { percent, sent } = goal.current;
        const next = {
          percent: Math.max(now.percent, now.percent + (percent - now.percent) * 0.16),
          sent: sent === null ? null : (now.sent ?? 0) + (sent - (now.sent ?? 0)) * 0.16,
        };
        const still =
          Math.abs(next.percent - now.percent) < 0.01 &&
          Math.abs((next.sent ?? 0) - (now.sent ?? 0)) < 1000;
        return still ? now : next;
      });
    }, 80);
    return () => clearInterval(timer);
  }, [id, active]);

  return shown;
}

export function Bar({ value, label }: { value: number | null; label: string }) {
  return (
    <span
      className={`bar-track ${value === null ? 'is-waiting' : ''}`}
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={value === null ? undefined : Math.round(value)}
    >
      <i style={{ transform: `scaleX(${(value ?? 0) / 100})` }} />
    </span>
  );
}

/* Percent, what is happening, how much was sent and how long is left. */
export function JobProgress({ job, live }: { job: Job; live: Live }) {
  const { progress } = job;
  const amount =
    progress?.bytes_sent != null && job.phase === 'sending'
      ? transferred(live.sent ?? progress.bytes_sent, progress.bytes_total)
      : null;
  const details = [amount, timeLeft(progress?.eta_seconds ?? null)].filter(Boolean).join(', ');
  return (
    <div className="job-progress glass">
      {progress && <b className="num">{Math.floor(live.percent)}%</b>}
      <div aria-live="polite">
        <strong>{phaseText(job)}</strong>
        <span className="num">{progress ? details || 'Keep the phone unlocked' : job.message}</span>
      </div>
      <Bar value={progress ? live.percent : null} label={phaseText(job)} />
    </div>
  );
}

export const focusOf = (job: Job | null, live: Live) =>
  job?.progress ? 0.08 + (live.percent / 100) * 0.92 : 1;
