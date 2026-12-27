/* A device is paired by a tool on the person's computer that uploads a pairing file. */
import { createPrivateKey, createPublicKey, randomBytes, randomUUID } from 'node:crypto';
import multer from 'multer';
import QRCode from 'qrcode';
import { transaction } from '../db/database.mjs';
import { requireUser } from '../http/guards.mjs';
import { readPlist } from '../ipa/plist.mjs';
import { ACTIVE, activeSQL, enqueue } from '../jobs/queue.mjs';
import { HttpError } from '../lib/http-error.mjs';
import { hashToken, seal } from '../lib/security.mjs';
import { parseJson } from '../lib/util.mjs';
import { say } from '../messages/index.mjs';
import { ownedDevice } from './devices.mjs';

const LIFETIME_MS = 10 * 60000;
// After the upload the tool stays with the person until the phone is connected.
const FOLLOW_MS = 60 * 60000;
const TUNNEL_NAME = 'Sidewake';
// The DER header that turns 32 raw bytes into an Ed25519 private key.
const ED25519_PKCS8 = Buffer.from('302e020100300506032b657004220420', 'hex');

function checkPairing(bytes) {
  const parsed = readPlist(bytes);
  if (
    !(parsed?.private_key instanceof Uint8Array) ||
    parsed.private_key.length !== 32 ||
    !(parsed.public_key instanceof Uint8Array) ||
    parsed.public_key.length !== 32 ||
    typeof parsed.identifier !== 'string' ||
    !parsed.identifier ||
    parsed.identifier.length > 200
  )
    throw new HttpError(400, 'bad_pairing', say('error.badPairing'));
  const key = createPrivateKey({
    format: 'der',
    type: 'pkcs8',
    key: Buffer.concat([ED25519_PKCS8, Buffer.from(parsed.private_key)]),
  });
  const publicKey = createPublicKey(key).export({ type: 'spki', format: 'der' }).subarray(-32);
  if (!publicKey.equals(Buffer.from(parsed.public_key)))
    throw new HttpError(400, 'pairing_keys', say('error.pairingKeys'));
}

/* The dark modules as rows of '0' and '1', without the quiet zone. */
function qrRows(text) {
  const { size, data } = QRCode.create(text).modules;
  return Array.from({ length: size }, (_, row) =>
    Array.from(data.slice(row * size, (row + 1) * size), (dark) => (dark ? '1' : '0')).join(''),
  );
}

export function mountPairing(app, { db, config, event, worker, vpn }) {
  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 1024 * 1024, files: 1, fields: 4 },
  });

  app.post('/api/devices/:id/pairing-session', requireUser, (req, res) => {
    const device = ownedDevice(db, req);
    const id = randomUUID();
    const token = randomBytes(24).toString('hex');
    const expires = Date.now() + LIFETIME_MS;
    db.prepare('DELETE FROM pairing_sessions WHERE device_id=? AND (used=0 OR expires<=?)').run(
      device.id,
      Date.now(),
    );
    db.prepare('INSERT INTO pairing_sessions(id,device_id,token,expires) VALUES(?,?,?,?)').run(
      id,
      device.id,
      hashToken(token),
      expires,
    );
    res.json({ id, token, expires_at: new Date(expires).toISOString() });
  });

  app.get('/api/devices/:id/pairing-session/:session', requireUser, (req, res) => {
    const device = ownedDevice(db, req);
    const entry = db
      .prepare('SELECT used,expires FROM pairing_sessions WHERE id=? AND device_id=?')
      .get(req.params.session, device.id);
    // A missing session was replaced by a newer one.
    if (!entry) return res.json({ used: false, expired: true });
    res.json({ used: !!entry.used, expired: !entry.used && entry.expires <= Date.now() });
  });

  /* No cookie: the one-time token is the permission, and it reaches this one device. */
  function session(req) {
    const found = db
      .prepare(
        `SELECT pairing_sessions.*,devices.user_id,devices.name,devices.status AS device_status,
            users.disabled FROM pairing_sessions
          JOIN devices ON devices.id=pairing_sessions.device_id
          JOIN users ON users.id=devices.user_id WHERE pairing_sessions.id=?`,
      )
      .get(req.params.session);
    const ended = () => new HttpError(410, 'pairing_expired', say('error.pairingSession'));
    if (!found) throw ended();
    if (hashToken(req.get('X-Pairing-Token') || '') !== found.token)
      throw new HttpError(401, 'pairing_token', say('error.pairingToken'));
    if (found.expires <= Date.now() || found.device_status === 'revoked' || found.disabled)
      throw ended();
    return found;
  }

  const deviceRow = (id) => db.prepare('SELECT * FROM devices WHERE id=?').get(id);

  function tunnel(device) {
    const mode = vpn.mode;
    const { connected, provisioned } = vpn.peerState(device.id);
    const ready = mode === 'vpn' && vpn.configured && provisioned && !!device.vpn_ip;
    const profile = ready ? vpn.profile(device) : null;
    return {
      mode,
      configured: vpn.configured,
      connected,
      tunnel: ready ? TUNNEL_NAME : null,
      qr: ready ? qrRows(profile) : null,
      profile,
      settings: ready ? vpn.settings(device) : [],
    };
  }

  /* The connection check as the tool shows it. A result from before this upload does not count. */
  function checkState(entry) {
    const job = db
      .prepare(
        `SELECT * FROM jobs WHERE device_id=? AND kind='check'
          ORDER BY created_at DESC, rowid DESC LIMIT 1`,
      )
      .get(entry.device_id);
    const idle = { status: 'idle', message: '' };
    if (!job) return idle;
    if (ACTIVE.includes(job.status)) return { status: 'running', message: job.message };
    const uploaded = entry.used ? entry.expires - FOLLOW_MS : Infinity;
    if (!(Date.parse(job.finished_at) >= uploaded) || job.status === 'cancelled') return idle;
    return { status: job.status === 'succeeded' ? 'done' : 'failed', message: job.message };
  }

  app.get('/api/pairing/:session', (req, res) => {
    const entry = session(req);
    const device = deviceRow(entry.device_id);
    const state = parseJson(device.engine_state, null);
    res.json({
      device: device.name,
      expires_at: new Date(entry.expires).toISOString(),
      paired: !!db.prepare('SELECT 1 FROM secrets WHERE device_id=?').get(device.id),
      network: tunnel(device),
      check: checkState(entry),
      account_ready: !!state?.account?.ready,
      setup_path: `/devices/${device.id}/setup`,
    });
  });

  app.post('/api/pairing/:session/upload', upload.single('pairing'), (req, res) => {
    const entry = session(req);
    if (entry.used) throw new HttpError(410, 'pairing_expired', say('error.pairingSession'));
    if (!req.file) throw new HttpError(400, 'no_file', say('error.noPairing'));
    checkPairing(req.file.buffer);
    // A readable file is not a proven pairing; only a later check of the phone proves it.
    transaction(db, () => {
      db.prepare('INSERT OR REPLACE INTO secrets VALUES(?,?)').run(
        entry.device_id,
        seal(req.file.buffer, config.masterKey, entry.device_id),
      );
      db.prepare('UPDATE pairing_sessions SET used=1,expires=? WHERE id=?').run(
        Date.now() + FOLLOW_MS,
        entry.id,
      );
      db.prepare(
        `UPDATE devices SET status='pairing_uploaded',imported_digest=NULL,engine_state=NULL,
          last_error=NULL WHERE id=?`,
      ).run(entry.device_id);
      db.prepare(
        `UPDATE jobs SET next_attempt=0 WHERE device_id=? AND status IN (${activeSQL})`,
      ).run(entry.device_id, ...ACTIVE);
      event(entry.user_id, say('event.pairingUploaded'), entry.name);
    });
    // The pairing is stored either way; the profile can also be created in the portal.
    if (vpn.configured)
      try {
        vpn.provision(deviceRow(entry.device_id));
      } catch (error) {
        if (!(error instanceof HttpError)) throw error;
      }
    worker.wake();
    res.json({ ok: true });
  });

  app.post('/api/pairing/:session/check', (req, res) => {
    const entry = session(req);
    const id = enqueue(db, { userId: entry.user_id, deviceId: entry.device_id, kind: 'check' });
    db.prepare('UPDATE jobs SET next_attempt=0 WHERE id=?').run(id);
    worker.wake();
    res.status(202).json({ ok: true });
  });
}
