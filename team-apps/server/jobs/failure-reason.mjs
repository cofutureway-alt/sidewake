/* Turns the engine's log into one sentence a person can act on. */
import { say } from '../messages/index.mjs';

/* The engine's own error line, without prefixes, bullets, quotes or source locations. */
export function engineDetail(lines = []) {
  const raw =
    [...lines].reverse().find((line) => /error/i.test(line)) || lines[lines.length - 1] || '';
  const text = String(raw)
    .replace(/^\s*(JIT )?error:\s*/i, '')
    .replace(/^(app signing failed|firma dell'app non riuscita):\s*/i, '')
    .replace(/[\u2570\u2502].*?\.rs:\d+/g, '')
    .replace(/[\u25cf\u2022"\u201c\u201d]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return text.length > 300 ? `${text.slice(0, 297)}\u2026` : text;
}

const CAUSES = [
  ['fail.certLimit', (t) => /certificate/.test(t) && /already|maximum|limit|revoke/.test(t)],
  ['fail.devMode', (t) => /developer mode/.test(t)],
  ['fail.quota', (t) => /quota|maximum number|app id.*limit|10 app|available app ids/.test(t)],
  ['fail.pairing', (t) => /pairing|trust/.test(t)],
  ['fail.timeout', (t) => /timed out|timeout|cannot connect|unreachable|non risponde/.test(t)],
  ['fail.signing', (t) => /signing|entitlement|invalid bundle|invalid ipa/.test(t)],
];

export function failureReason(state, names = {}) {
  const lines = (state.job?.lines || []).slice(-20);
  const text = lines.join(' ').toLowerCase();
  const ids = text.match(
    /not enough available app ids\.?\s*(\d+) are required,? but only (\d+) (?:are|is) available/,
  );
  if (ids) {
    const vars = { ...names, required: ids[1], available: ids[2] };
    return { key: 'fail.appIds', message: say('fail.appIds', vars) };
  }
  const key = CAUSES.find(([, matches]) => matches(text))?.[0] ?? 'fail.general';
  const reason = say(key, names);
  const detail = engineDetail(lines);
  if (!detail) return { key, message: reason };
  // The plain explanation first, then the engine's exact words.
  return { key, message: say('fail.withDetail', { reason, detail }) };
}
