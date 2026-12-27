// Run this dedicated agent with CAP_NET_ADMIN. The web API needs no network privileges.
import 'dotenv/config';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readFileSync, writeFileSync, renameSync, mkdirSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { readEnv } from './config/legacy.mjs';
import { validKey } from './lib/wireguard.mjs';

const run = promisify(execFile);
const iface = readEnv('WG_INTERFACE', 'wg-sidewake');
if (!/^[a-zA-Z0-9_-]{1,15}$/.test(iface)) throw new Error('Invalid dedicated WireGuard interface');
const dir = join(resolve(readEnv('DATA_DIR', '.data')), 'vpn');
mkdirSync(dir, { recursive: true, mode: 0o700 });
const tool = readEnv('WG_TOOL') === 'awg' ? 'awg' : 'wg';
const wg = (args) => run(tool, args, { timeout: 10000, windowsHide: true, maxBuffer: 128 * 1024 });
let stopping = false;
process.on('SIGTERM', () => {
  stopping = true;
});
process.on('SIGINT', () => {
  stopping = true;
});

function readDesired() {
  const desired = JSON.parse(readFileSync(join(dir, 'desired.json'), 'utf8'));
  if (
    desired.version !== 1 ||
    !/^10\.\d{1,3}\.\d{1,3}$/.test(desired.prefix) ||
    !validKey(desired.server_public_key) ||
    !Array.isArray(desired.peers) ||
    desired.peers.length > 253
  )
    throw new Error('Invalid desired peer set');
  const ips = new Set();
  const keys = new Set();
  for (const peer of desired.peers) {
    if (
      !validKey(peer.public_key) ||
      !peer.ip.startsWith(`${desired.prefix}.`) ||
      !/^\d+$/.test(peer.ip.slice(desired.prefix.length + 1)) ||
      +peer.ip.split('.').at(-1) < 2 ||
      +peer.ip.split('.').at(-1) > 254 ||
      ips.has(peer.ip) ||
      keys.has(peer.public_key)
    )
      throw new Error('Invalid peer assignment');
    ips.add(peer.ip);
    keys.add(peer.public_key);
  }
  return { desired, keys };
}

while (!stopping) {
  let peers = [];
  const stats = {};
  let error = null;
  try {
    const { desired, keys } = readDesired();
    const { stdout: server } = await wg(['show', iface, 'public-key']);
    if (server.trim() !== desired.server_public_key)
      throw new Error('Server public key does not match dedicated interface');
    const { stdout: current } = await wg(['show', iface, 'peers']);
    for (const key of current.trim().split(/\s+/).filter(Boolean))
      if (!keys.has(key)) await wg(['set', iface, 'peer', key, 'remove']);
    for (const peer of desired.peers)
      await wg(['set', iface, 'peer', peer.public_key, 'allowed-ips', `${peer.ip}/32`]);
    peers = desired.peers;
    // Handshake and traffic per peer. Endpoints (phone addresses) are not stored.
    const { stdout: dump } = await wg(['show', iface, 'dump']);
    for (const line of dump.trim().split('\n').slice(1)) {
      const [key, , , , handshake, rx, tx] = line.split('\t');
      if (keys.has(key)) stats[key] = { handshake: +handshake || 0, rx: +rx || 0, tx: +tx || 0 };
    }
  } catch {
    error =
      'The team network could not be applied. Check the WireGuard interface, its key and the agent permissions.';
  }
  const temp = join(dir, 'applied.tmp');
  writeFileSync(
    temp,
    JSON.stringify({ checked_at: new Date().toISOString(), peers, stats, error }),
    {
      mode: 0o644,
    },
  );
  renameSync(temp, join(dir, 'applied.json'));
  await new Promise((done) => setTimeout(done, 5000));
}
