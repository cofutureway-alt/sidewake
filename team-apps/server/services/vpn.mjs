/* The team network. The portal writes the wanted peers to a file; vpn-agent.mjs applies them
   and reports back in another. */
import { mkdirSync, writeFileSync, renameSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { transaction } from '../db/database.mjs';
import { HttpError } from '../lib/http-error.mjs';
import { seal, unseal } from '../lib/security.mjs';
import { validKey, wireGuardKeys } from '../lib/wireguard.mjs';
import { say } from '../messages/index.mjs';

const AGENT_FRESH_MS = 90000;
const HANDSHAKE_FRESH_MS = 180000;

export class VpnService {
  constructor({ db, root, key, config }) {
    this.db = db;
    this.key = key;
    this.dir = join(root, 'vpn');
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const { mode = 'vpn', publicKey, endpoint, prefix, awg } = config;
    Object.assign(this, { mode, publicKey, endpoint, prefix, awg });
    if (!/^10\.\d{1,3}\.\d{1,3}$/.test(prefix) || prefix.split('.').some((v) => +v > 255))
      throw new Error('SIDEWAKE_WG_PREFIX must be a private 10.x.x /24 prefix');
    if (endpoint && !/^(?:[a-zA-Z0-9.-]+|\[[a-fA-F0-9:]+\]):\d{1,5}$/.test(endpoint))
      throw new Error('Invalid WireGuard endpoint');
    const port = Number(endpoint.split(':').at(-1));
    if (endpoint && (port < 1 || port > 65535)) throw new Error('Invalid WireGuard UDP port');
    if (publicKey && !validKey(publicKey)) throw new Error('Invalid WireGuard server public key');
    if (awg.some(([, value]) => !/^\d{1,10}$/.test(value)))
      throw new Error('AmneziaWG parameters must be non-negative integers');
  }

  /* On a local network there is no tunnel: the engine finds each phone by itself. */
  get wifi() {
    return this.mode === 'wifi';
  }

  get configured() {
    if (this.wifi) return true;
    return !!this.publicKey && !!this.endpoint;
  }

  agent() {
    try {
      return JSON.parse(readFileSync(join(this.dir, 'applied.json'), 'utf8'));
    } catch {
      return null; // the agent has not run yet
    }
  }

  status() {
    const agent = this.agent();
    if (this.wifi) return { mode: this.mode, configured: true, online: true };
    return {
      mode: this.mode,
      configured: this.configured,
      online: !!agent && Date.now() - Date.parse(agent.checked_at) < AGENT_FRESH_MS,
    };
  }

  provision(device) {
    if (this.wifi) return;
    if (!this.configured) throw new HttpError(503, 'network_setup', say('error.vpnSetup'));
    if (!this.db.prepare('SELECT 1 FROM vpn_peers WHERE device_id=?').get(device.id)) {
      const keys = wireGuardKeys();
      transaction(this.db, () => {
        const ip = device.vpn_ip ?? this.freeAddress();
        if (!ip) throw new HttpError(409, 'network_full', say('error.vpnFull'));
        this.db.prepare('UPDATE devices SET vpn_ip=? WHERE id=?').run(ip, device.id);
        this.db
          .prepare('INSERT INTO vpn_peers VALUES(?,?,?,?,?)')
          .run(
            device.id,
            keys.publicKey,
            seal(Buffer.from(keys.privateKey), this.key, `vpn:${device.id}`),
            'pending',
            new Date().toISOString(),
          );
      });
    }
    this.exportDesired();
  }

  freeAddress() {
    const taken = new Set(
      this.db
        .prepare('SELECT vpn_ip FROM devices WHERE vpn_ip IS NOT NULL')
        .all()
        .map((row) => row.vpn_ip),
    );
    for (let host = 2; host <= 254; host += 1)
      if (!taken.has(`${this.prefix}.${host}`)) return `${this.prefix}.${host}`;
    return null;
  }

  exportDesired() {
    if (this.wifi) return;
    const peers = this.db
      .prepare(
        `SELECT vpn_peers.public_key, devices.vpn_ip AS ip
         FROM vpn_peers JOIN devices ON devices.id=device_id JOIN users ON users.id=devices.user_id
         WHERE devices.status!='revoked' AND users.disabled=0 ORDER BY device_id`,
      )
      .all();
    const desired = { version: 1, prefix: this.prefix, server_public_key: this.publicKey, peers };
    const temp = join(this.dir, 'desired.tmp');
    writeFileSync(temp, JSON.stringify(desired), { mode: 0o600 });
    renameSync(temp, join(this.dir, 'desired.json'));
  }

  /* `agent` can be passed in to read the status file once for many devices. */
  peerState(deviceId, agent = this.agent()) {
    if (this.wifi) return this.localState(deviceId);
    const peer = this.db
      .prepare('SELECT public_key FROM vpn_peers WHERE device_id=?')
      .get(deviceId);
    const stat = peer && agent?.stats?.[peer.public_key];
    const applied =
      !!peer &&
      !!agent &&
      !agent.error &&
      Date.now() - Date.parse(agent.checked_at) < AGENT_FRESH_MS &&
      !!agent.peers?.some((item) => item.public_key === peer.public_key);
    // WireGuard renews the handshake about every 2 minutes while the tunnel is up.
    const connected = applied && !!stat?.handshake;
    return {
      provisioned: !!peer,
      applied,
      connected: connected && Date.now() - stat.handshake * 1000 < HANDSHAKE_FRESH_MS,
      handshake_at: stat?.handshake ? new Date(stat.handshake * 1000).toISOString() : null,
      received: stat?.rx || 0,
      sent: stat?.tx || 0,
    };
  }

  /* On Wi-Fi the last time the phone answered stands in for the handshake. */
  localState(deviceId) {
    const seen = this.db.prepare('SELECT checked_at FROM devices WHERE id=?').get(deviceId);
    const at = seen?.checked_at ?? null;
    return {
      provisioned: true,
      applied: !!at,
      connected: !!at && Date.now() - Date.parse(at) < HANDSHAKE_FRESH_MS,
      handshake_at: at,
      received: 0,
      sent: 0,
    };
  }

  /* The profile's values as [section, name in the file, name in the AmneziaWG app, value]. */
  fields(device) {
    if (this.wifi) throw new HttpError(409, 'no_vpn', say('error.noVpn'));
    if (!this.configured) throw new HttpError(503, 'network_setup', say('error.vpnSetup'));
    const peer = this.db.prepare('SELECT * FROM vpn_peers WHERE device_id=?').get(device.id);
    if (!peer || !device.vpn_ip || device.status === 'revoked')
      throw new HttpError(404, 'no_profile', say('error.vpnProfile', { device: device.name }));
    const privateKey = unseal(peer.envelope, this.key, `vpn:${device.id}`).toString();
    return [
      ['Interface', 'PrivateKey', 'Private key', privateKey],
      ['Interface', 'Address', 'Addresses', `${device.vpn_ip}/32`],
      ...this.awg.map(([name, value]) => ['Interface', name, name, value]),
      ['Peer', 'PublicKey', 'Public key', this.publicKey],
      ['Peer', 'Endpoint', 'Endpoint', this.endpoint],
      ['Peer', 'AllowedIPs', 'Allowed IPs', `${this.prefix}.1/32`],
      ['Peer', 'PersistentKeepalive', 'Persistent keepalive', '25'],
    ];
  }

  settings(device) {
    return this.fields(device).map(([group, , name, value]) => ({ group, name, value }));
  }

  profile(device) {
    const fields = this.fields(device);
    const section = (title) =>
      `[${title}]\n` +
      fields
        .filter(([group]) => group === title)
        .map(([, key, , value]) => `${key} = ${value}\n`)
        .join('');
    return `${section('Interface')}\n${section('Peer')}`;
  }

  reconcileRevocations() {
    if (this.wifi) return;
    const applied = this.agent();
    if (!applied) return;
    const age = Date.now() - Date.parse(applied.checked_at);
    if (applied.error || !Number.isFinite(age) || age < 0 || age > AGENT_FRESH_MS) return;
    if (!Array.isArray(applied.peers)) return;
    const retired = this.db
      .prepare(
        `SELECT vpn_peers.device_id,vpn_peers.public_key FROM vpn_peers
         JOIN devices ON devices.id=device_id WHERE devices.status='revoked'`,
      )
      .all();
    for (const row of retired) {
      if (applied.peers.some((peer) => peer.public_key === row.public_key)) continue;
      transaction(this.db, () => {
        this.db.prepare('DELETE FROM vpn_peers WHERE device_id=?').run(row.device_id);
        this.db
          .prepare("UPDATE devices SET vpn_ip=NULL WHERE id=? AND status='revoked'")
          .run(row.device_id);
      });
    }
  }
}
