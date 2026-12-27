/* Every sentence the portal says, in one place. `{device}` and `{app}` are filled with
   names; when a name is unknown a plain noun takes its place. */
import { api } from './api.mjs';
import { jobs } from './jobs.mjs';
import { notices } from './notices.mjs';
import { wifi } from './wifi.mjs';

const messages = { ...api, ...jobs, ...notices };
const FALLBACK = { device: 'the iPhone', app: 'the app', member: 'this person' };

let overrides = {};

/* Without a VPN no sentence may send the reader to AmneziaWG. */
export function useNetworkMode(mode) {
  overrides = mode === 'wifi' ? wifi : {};
}

export function say(key, vars = {}) {
  const template = overrides[key] ?? messages[key];
  if (template === undefined) throw new Error(`Unknown message: ${key}`);
  const text = template.replace(/\{(\w+)\}/g, (_, name) =>
    String(vars[name] || FALLBACK[name] || ''),
  );
  return text.charAt(0).toUpperCase() + text.slice(1);
}
