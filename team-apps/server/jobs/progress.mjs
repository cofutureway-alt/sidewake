/* Progress of a running job, as pure functions of what the engine logged and the time.
   An install reads: preparing 0-4, signing 4-22, sending 22-82, installing 82-97, checking 97-99.
   The engine reports one percentage for sending (0-70) and installing (70-100). */

export const RENEW_DEFAULT_MS = 45000;
const SIGNING_MS = 20000;
const PHASES = ['preparing', 'signing', 'sending', 'installing', 'renewing', 'checking'];
const SEND_SHARE = 70;
const STEP = 10;

const later = (a, b) => (PHASES.indexOf(b) > PHASES.indexOf(a) ? b : a);
// Approaches 1 without reaching it.
const ease = (elapsed, scale) => 1 - Math.exp(-Math.max(0, elapsed) / scale);
const between = (from, to, share) => from + (to - from) * Math.min(share, 0.99);

/* `floor` is what the job already showed, for example before the server restarted. */
export function createProgress({ kind, size = null, renewMs = RENEW_DEFAULT_MS, floor = 0, now }) {
  const phase = kind === 'check' ? 'checking' : 'preparing';
  return { kind, size, renewMs, phase, since: { [phase]: now }, points: [], floor };
}

function enter(state, phase, now) {
  const next = later(state.phase, phase);
  if (next === state.phase) return state;
  return { ...state, phase: next, since: { ...state.since, [next]: now } };
}

/* Engine lines such as "Installation progress: 30% (12s)", one point per new percentage. */
function newPoints(points, lines, now) {
  const result = [...points];
  for (const line of lines) {
    const match = /Installation progress: (\d+)%(?: \((\d+)s\))?/.exec(line);
    if (!match) continue;
    const percent = Math.min(100, Number(match[1]));
    if (result.length && percent <= result.at(-1).percent) continue;
    result.push({ percent, seconds: match[2] === undefined ? null : Number(match[2]), at: now });
  }
  return result;
}

/* What the worker learned: `execute` when the engine started the install or renewal itself. */
export function observe(state, { execute = false, lines = [] } = {}, now) {
  // Keep what was shown so far, so a new measurement can never move the bar back.
  let next = { ...state, floor: snapshot(state, now).percent };
  if (next.kind === 'renew' && execute) next = enter(next, 'renewing', now);
  if (next.kind !== 'install' || !execute) return next;
  if (lines.some((line) => line.startsWith('Signing the IPA'))) next = enter(next, 'signing', now);
  if (lines.some((line) => /^(Packing the signed app|Installing the signed app)/.test(line)))
    next = enter(next, 'sending', now);
  const points = newPoints(next.points, lines, now);
  if (!points.length) return next;
  next = { ...next, points };
  const reached = points.at(-1).percent;
  return enter(
    next,
    reached >= 100 ? 'checking' : reached >= SEND_SHARE ? 'installing' : 'sending',
    now,
  );
}

/* Engine percent per second, from the last two points; null until there are two. */
function speedOf(points) {
  if (points.length < 2) return null;
  const last = points.at(-1);
  for (let index = points.length - 2; index >= 0; index -= 1) {
    const earlier = points[index];
    let seconds =
      last.seconds === null || earlier.seconds === null ? 0 : last.seconds - earlier.seconds;
    if (seconds <= 0) seconds = (last.at - earlier.at) / 1000;
    if (seconds > 0) return (last.percent - earlier.percent) / seconds;
  }
  return null;
}

/* The engine percentage now: it moves at the observed speed but stays below the next step. */
function enginePercent(state, now) {
  const last = state.points.at(-1);
  if (!last) return 0;
  const speed = speedOf(state.points);
  if (!speed || last.percent >= 100) return last.percent;
  const nextStep = Math.min(100, (Math.floor(last.percent / STEP) + 1) * STEP);
  return Math.min(last.percent + (speed * (now - last.at)) / 1000, nextStep - 0.5);
}

function overall(state, now) {
  const elapsed = now - (state.since[state.phase] ?? now);
  if (state.kind === 'check') return between(0, 100, ease(elapsed, 10000));
  if (state.phase === 'preparing')
    return between(0, state.kind === 'renew' ? 10 : 4, ease(elapsed, 8000));
  if (state.phase === 'signing') return between(4, 22, ease(elapsed, SIGNING_MS));
  if (state.phase === 'renewing') return between(10, 90, ease(elapsed, state.renewMs / 2));
  if (state.phase === 'checking')
    return state.kind === 'renew'
      ? between(90, 99, ease(elapsed, 5000))
      : between(97, 99, ease(elapsed, 5000));
  const engine = enginePercent(state, now);
  return engine < SEND_SHARE
    ? 22 + (engine / SEND_SHARE) * 60
    : 82 + ((engine - SEND_SHARE) / (100 - SEND_SHARE)) * 15;
}

function bytes(state, now) {
  if (state.kind !== 'install' || !state.size) return { bytes_sent: null, bytes_total: null };
  const share =
    state.phase === 'preparing' || state.phase === 'signing'
      ? 0
      : state.phase === 'sending'
        ? enginePercent(state, now) / SEND_SHARE
        : 1;
  return { bytes_sent: Math.round(state.size * Math.min(1, share)), bytes_total: state.size };
}

export function snapshot(state, now) {
  const transferring = state.phase === 'sending' || state.phase === 'installing';
  const speed = transferring ? speedOf(state.points) : null;
  const measured = transferring && (state.phase === 'installing' || state.points.length > 0);
  return {
    phase: state.phase,
    percent: Math.max(state.floor, Math.round(overall(state, now) * 10) / 10),
    estimated: !measured,
    ...bytes(state, now),
    eta_seconds: speed ? Math.round((100 - enginePercent(state, now)) / speed) : null,
  };
}

export function medianDuration(durations) {
  const sorted = durations.filter((value) => value > 0).sort((a, b) => a - b);
  if (!sorted.length) return RENEW_DEFAULT_MS;
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}
