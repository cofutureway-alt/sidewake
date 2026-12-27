// Stands in for what surrounds the portal: the VPN agent, the phones on the network and the
// Windows connector that uploads a pairing file.
import { renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { seal } from '../../server/lib/security.mjs';
import { pairingFile } from '../../tests/helpers/portal.mjs';

const JOIN_MS = 8000;
const PAIR_MS = 8000;
const SESSION_MS = 10 * 60000;

export function createDemoPhones() {
  const joined = new Set();
  const wanted = new Map(); // device id -> when the phone was first expected
  let offline = new Set();
  let context;
  let timer;

  // The connector: a pairing session that is left open for a moment gets its file.
  function pair() {
    const { db, config, services } = context;
    const waiting = db
      .prepare(
        `SELECT pairing_sessions.id AS session,devices.* FROM pairing_sessions
          JOIN devices ON devices.id=device_id
          WHERE used=0 AND expires<=? AND expires>? AND devices.status!='revoked'
            AND NOT EXISTS (SELECT 1 FROM secrets WHERE secrets.device_id=devices.id)`,
      )
      .all(Date.now() + SESSION_MS - PAIR_MS, Date.now());
    for (const { session, ...device } of waiting) {
      db.prepare('INSERT OR REPLACE INTO secrets VALUES(?,?)').run(
        device.id,
        seal(pairingFile(), config.masterKey, device.id),
      );
      db.prepare('UPDATE pairing_sessions SET used=1,expires=? WHERE id=?').run(
        Date.now() + 3600000,
        session,
      );
      db.prepare("UPDATE devices SET status='pairing_uploaded' WHERE id=?").run(device.id);
      services.vpn.provision(device);
    }
  }

  function tick() {
    const { db, config, services } = context;
    pair();
    const wifi = config.vpn.mode === 'wifi';
    const devices = db
      .prepare(
        `SELECT devices.id,vpn_peers.public_key,secrets.device_id AS paired FROM devices
          LEFT JOIN vpn_peers ON vpn_peers.device_id=devices.id
          LEFT JOIN secrets ON secrets.device_id=devices.id WHERE devices.status!='revoked'`,
      )
      .all();
    const now = Date.now();
    for (const device of devices) {
      if (joined.has(device.id) || !(wifi ? device.paired : device.public_key)) continue;
      if (!wanted.has(device.id)) wanted.set(device.id, now);
      if (now - wanted.get(device.id) < JOIN_MS) continue;
      joined.add(device.id);
      // A request that waited for the network starts at once.
      db.prepare('UPDATE jobs SET next_attempt=0 WHERE device_id=?').run(device.id);
    }
    // Phones that are on the network keep answering.
    for (const id of joined)
      if (!offline.has(id))
        db.prepare('UPDATE devices SET checked_at=? WHERE id=? AND checked_at IS NOT NULL').run(
          new Date(now).toISOString(),
          id,
        );
    if (wifi) return;
    const up = devices.filter((device) => device.public_key && joined.has(device.id));
    const stats = up.map((device) => [
      device.public_key,
      {
        handshake: Math.floor((offline.has(device.id) ? now - 86_400_000 : now) / 1000),
        rx: 48_000_000,
        tx: 910_000_000,
      },
    ]);
    const file = join(services.vpn.dir, 'applied.json');
    writeFileSync(
      `${file}.tmp`,
      JSON.stringify({
        checked_at: new Date(now).toISOString(),
        peers: up.map((device) => ({ public_key: device.public_key })),
        stats: Object.fromEntries(stats),
        error: null,
      }),
    );
    try {
      renameSync(`${file}.tmp`, file);
    } catch {
      /* Windows refuses while the file is being read; the next tick writes it */
    }
  }

  return {
    reachable: (id) => joined.has(id) && !offline.has(id),
    start({ connected, away, ...rest }) {
      context = rest;
      offline = new Set(away);
      for (const id of connected) joined.add(id);
      tick();
      timer = setInterval(tick, 1000);
    },
    stop: () => clearInterval(timer),
  };
}
