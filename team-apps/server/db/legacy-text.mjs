/* One-time rewrite of the texts the first release stored in Arabic. */
import { parseJson } from '../lib/util.mjs';

const ARABIC = /[\u0600-\u06ff\u0750-\u077f\ufb50-\ufdff\ufe70-\ufefc]/;

export const NEUTRAL = 'This is a record from an earlier version of the portal.';

// Message keys of the first release.
const OLD_KEYS = {
  'srv.job.certLimit':
    'The Apple account reached its signing certificate limit. Ask the administrator before replacing a certificate.',
  'srv.job.devMode': 'Developer Mode was off. Turn it on, restart the iPhone and try again.',
  'srv.job.quota':
    'The Apple account reached its app or App ID limit. Review its apps and try again.',
  'srv.job.appIds':
    'The Apple account needed {required} App IDs and had {available}. Install without extensions.',
  'srv.job.withDetail': 'The request failed. Reason: {detail}',
  'srv.job.pairing': 'The pairing needed a refresh. Pair the iPhone again.',
  'srv.job.timeout': 'The connection to the iPhone timed out. Connect the phone and try again.',
  'srv.job.signing': 'The app could not be signed with this Apple account.',
  'srv.job.failure': 'The request failed. Try it again.',
  'srv.job.deviceDeadline': 'The wait for the iPhone timed out. Try again.',
  'srv.job.waitConfiguration': 'Waiting for the signing service to be set up.',
  'srv.job.cancelledUnavailable': 'Cancelled because the device or account was unavailable.',
  'srv.job.waitPairing': 'Pair the iPhone to continue.',
  'srv.job.waitVpn': 'Set up the network profile of this iPhone to continue.',
  'srv.job.waitVault': 'Waiting for the signing service to be set up.',
  'srv.job.waitAccount': 'Sign in with an Apple account to continue.',
  'srv.job.engineBusyWait': 'Waiting for the current operation to finish.',
  'srv.job.engineBusyQueued': 'Waiting for the current operation to finish.',
  'srv.job.engineBusyRetry': 'Waiting for the current operation to finish.',
  'srv.job.fileMissing': 'The app file was missing. Ask the administrator to import it again.',
  'srv.job.noInstall': 'The app was not installed on this device.',
  'srv.job.appHidden': 'The app was hidden from the library.',
  'srv.job.probeRunning': 'Checking the iPhone.',
  'srv.job.installRunning': 'Installing the app.',
  'srv.job.renewRunning': 'Renewing the app.',
  'srv.job.identityMismatch': 'This is not the iPhone that was paired. Pair this device again.',
  'srv.job.phoneError': 'The iPhone was not reachable.',
  'srv.job.reprobing': 'Waiting for the iPhone to connect.',
  'srv.job.interrupted': 'The result was lost after an interruption. Check the iPhone.',
  'srv.job.needsCode': 'Enter the Apple verification code.',
  'srv.job.waitingPhone': 'Waiting for the iPhone.',
  'srv.job.deadlinePassed': 'The operation took too long. Check the iPhone.',
  'srv.job.unknownOutcome': 'The result is unknown. Check the iPhone.',
  'srv.job.identityDiff': 'This is not the iPhone that was paired.',
  'srv.job.phoneUnavailable': 'Waiting for the iPhone to connect.',
  'srv.job.checkDone': 'The iPhone was reached.',
  'srv.job.probeDone': 'The iPhone was reached.',
  'srv.job.unverified': 'The result could not be verified. Check the iPhone.',
  'srv.job.installDone': 'The app was installed.',
  'srv.job.renewDone': 'The app was renewed.',
  'srv.job.disconnectReview': 'The signing service disconnected. Check the iPhone.',
  'srv.job.cancelledByUser': 'You cancelled this request.',
  'srv.job.cancelledDevice': 'The device was unpaired.',
  'srv.job.cancelledMember': 'The account was disabled.',
  'srv.job.queued': 'Waiting in line.',
  'srv.job.revokedDuringRun': 'The device was unpaired during the operation. Check the iPhone.',
  'srv.notif.jobDone': 'Request completed',
  'srv.notif.jobReview': 'A request needs review',
  'srv.notif.jobFailed': 'A request failed',
  'srv.notif.renewal': 'An app needs renewal',
  'srv.notif.renewalDetail':
    '{app} on {device} expires soon. Keep the iPhone connected to renew it.',
  'srv.event.jobCompleted': 'A request completed',
  'srv.event.jobUpdated': 'A request changed',
  'srv.event.workspaceCreated': 'The workspace was created',
  'srv.event.welcome': 'Welcome to Sidewake',
  'srv.event.deviceAdded': 'A device was added',
  'srv.event.pairingUploaded': 'A pairing file was uploaded',
  'srv.event.pairingStored': 'The pairing file is stored and waits for a check.',
  'srv.event.deviceUnpaired': 'A device was unpaired',
  'srv.event.deviceRenamed': 'A device was renamed',
  'srv.event.memberAdded': 'A member was added',
  'srv.event.appleLoginStarted': 'An Apple sign-in started',
  'srv.event.appleLoggedOut': 'An Apple account was signed out',
  'srv.event.installQueued': 'An install was requested',
  'srv.event.renewQueued': 'A renewal was requested',
  'srv.event.jobRetried': 'A request was repeated',
  'srv.event.reviewedRetry': 'The result was reviewed on the iPhone.',
  'srv.event.manualRetry': 'Requested by hand.',
  'srv.event.passwordChanged': 'The password changed',
  'srv.event.sessionsEnded': 'Earlier sessions were ended.',
  'srv.event.memberDisabled': 'A member was disabled',
  'srv.event.memberEnabled': 'A member was enabled',
  'srv.event.resetLinkCreated': 'A reset link was created',
  'srv.event.passwordReset': 'The password was reset',
  'srv.event.appUpdated': 'An app was updated',
  'srv.event.appAdded': 'An app was added',
  'srv.event.appPublished': 'An app was published',
  'srv.event.appHidden': 'An app was hidden',
};

// English text of an old keyed message, or null when the key is not one of ours.
function render(key, vars = {}) {
  const template = OLD_KEYS[key];
  if (!template) return null;
  return template.replace(/\{(\w+)\}/g, (_, name) => {
    const value = String(vars?.[name] ?? '');
    return ARABIC.test(value) && name !== 'app' && name !== 'device' ? '' : value;
  });
}

const needsRewrite = (text) => ARABIC.test(text ?? '');

function rewriteJobs(db) {
  const update = db.prepare(
    'UPDATE jobs SET message=?,message_key=NULL,message_vars=NULL WHERE id=?',
  );
  for (const row of db.prepare('SELECT id,message,message_key,message_vars FROM jobs').all()) {
    const keyed = row.message_key?.startsWith('srv.');
    if (!keyed && !needsRewrite(row.message)) continue;
    const text = keyed ? render(row.message_key, parseJson(row.message_vars, {})) : null;
    update.run(text?.trim() || NEUTRAL, row.id);
  }
}

/* Events and notifications: {title,detail} keys in a JSON column. A plain detail beside a
   keyed title is usually a person's or device's name and is kept when the portal knows it. */
function rewriteRows(db, table, names) {
  const update = db.prepare(`UPDATE ${table} SET title=?,detail=?,keys=NULL WHERE id=?`);
  for (const row of db.prepare(`SELECT id,title,detail,keys FROM ${table}`).all()) {
    const keys = parseJson(row.keys, null);
    if (!keys && !needsRewrite(row.title) && !needsRewrite(row.detail)) continue;
    const field = (name) => {
      const entry = keys?.[name];
      const text = entry?.key ? render(entry.key, entry.vars) : null;
      if (text !== null) return text.trim() || NEUTRAL;
      const stored = row[name] ?? '';
      return needsRewrite(stored) && !names.has(stored) ? NEUTRAL : stored;
    };
    update.run(field('title'), field('detail'), row.id);
  }
}

function knownNames(db) {
  const sql = 'SELECT name FROM users UNION SELECT name FROM devices UNION SELECT name FROM apps';
  return new Set(
    db
      .prepare(sql)
      .all()
      .map((row) => row.name),
  );
}

export function translateLegacy(db) {
  const names = knownNames(db);
  rewriteJobs(db);
  rewriteRows(db, 'events', names);
  rewriteRows(db, 'notifications', names);
  for (const row of db.prepare('SELECT id,last_error FROM devices').all())
    if (needsRewrite(row.last_error))
      db.prepare('UPDATE devices SET last_error=? WHERE id=?').run(
        'The last check of this iPhone failed. Run a new check.',
        row.id,
      );
  for (const row of db.prepare('SELECT id,engine_state FROM devices').all()) {
    if (!needsRewrite(row.engine_state)) continue;
    const state = parseJson(row.engine_state, null);
    if (state?.phone) state.phone.error = !!state.phone.error;
    db.prepare('UPDATE devices SET engine_state=? WHERE id=?').run(
      state && !needsRewrite(JSON.stringify(state)) ? JSON.stringify(state) : null,
      row.id,
    );
  }
}
