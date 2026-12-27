export const jobs = {
  'job.queued': '{device} is next in line. Keep AmneziaWG on and the phone unlocked.',
  'job.probing': 'Looking for {device}. Keep it unlocked and on Wi‑Fi.',
  'job.installing': 'Installing {app} on {device}. Keep the phone unlocked and on Wi‑Fi.',
  'job.renewing': 'Renewing {app} on {device}. Keep the phone on Wi‑Fi.',
  'job.waitService': 'The signing service is not set up yet. Ask your administrator.',
  'job.serviceLost': 'The signing service is not answering. The request starts when it is back.',
  'job.waitVault': 'The signing service cannot protect passwords yet. Ask your administrator.',
  'job.waitNetwork': '{device} is not on the team network yet. Finish the network setup.',
  'job.waitPairing': '{device} is not paired yet. Pair it from the device page.',
  'job.waitAccount': '{device} has no Apple account yet. Sign in from the device page.',
  'job.engineBusy': 'Another device is being served. {device} is next.',
  'job.waitPhone':
    '{device} is not reachable. Open AmneziaWG on the phone, unlock it and stay on Wi‑Fi.',
  'job.needsCode': 'Apple sent a verification code for {device}. Enter it on the device page.',
  'job.installDone': '{app} is installed on {device}.',
  'job.renewDone': '{app} is renewed on {device}.',
  'job.checkDone': '{device} is connected and ready.',
  'job.cancelledByUser': 'You cancelled this request for {device}.',
  'job.cancelledDevice': '{device} was removed, so the request was cancelled.',
  'job.cancelledMember': 'The account was disabled, so the request was cancelled.',
  'job.cancelledHidden': '{app} is no longer in the library. Choose another app.',
  'job.cancelledUnavailable': '{device} is no longer available, so the request was cancelled.',
  'job.expired': '{device} was not reachable for two days. Start the request again.',
  'job.fileMissing':
    'The file of {app} is missing on the server. Ask your administrator to import it again.',
  'job.notInstalled': '{app} is not installed on {device}. Install it first.',
  'job.identity': '{device} answered as a different iPhone. Pair it again with the connector.',
  'job.interrupted':
    'The connection was lost while working on {device}. Check the phone before trying again.',
  'job.unverified':
    'The signing service finished, but {app} could not be confirmed on {device}. Check the phone.',
  'job.tooLong': 'The request on {device} took too long. Check the phone before trying again.',
  'job.removedWhileRunning': '{device} was removed during the request. Check the phone.',
  'fail.certLimit':
    'The Apple account has too many signing certificates for {app}. Ask your administrator.',
  'fail.devMode': 'Developer Mode is off on {device}. Turn it on, restart the phone and try again.',
  'fail.quota': 'The Apple account reached its app limit. Remove an app from it and try again.',
  'fail.appIds':
    '{app} needs {required} App IDs and the Apple account has {available}. Install it without extensions.',
  'fail.pairing': '{device} no longer trusts this server. Pair it again with the connector.',
  'fail.timeout':
    'The connection to {device} dropped. Open AmneziaWG, unlock the phone and try again.',
  'fail.signing': '{app} could not be signed with this Apple account. Ask your administrator.',
  'fail.general': '{app} could not be completed on {device}. Try again.',
  'fail.withDetail': '{reason} Details: {detail}',
};
