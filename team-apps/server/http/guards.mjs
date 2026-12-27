import { HttpError } from '../lib/http-error.mjs';
import { CLIENT_HEADERS } from '../config/legacy.mjs';
import { portalHosts } from '../config/network.mjs';
import { say } from '../messages/index.mjs';

export function requireUser(req, res, next) {
  if (!req.user) throw new HttpError(401, 'signed_out', say('error.signedOut'));
  next();
}

export function requireAdmin(req, res, next) {
  if (!req.user) throw new HttpError(401, 'signed_out', say('error.signedOut'));
  if (req.user.role !== 'admin') throw new HttpError(403, 'admin_only', say('error.adminOnly'));
  next();
}

function allowedOrigins(config, port) {
  const local = [5173, port].flatMap((value) =>
    portalHosts(config.listenHost).map((host) => new URL(`http://${host}:${value}`).origin),
  );
  return new Set(config.origin ? [...local, config.origin] : local);
}

/* Changes need the portal's own header, and a browser origin that belongs to it. */
export function requirePortalClient(config) {
  return (req, res, next) => {
    if (req.method === 'GET' || req.method === 'HEAD') return next();
    if (!CLIENT_HEADERS.some((name) => req.get(name)))
      throw new HttpError(403, 'forbidden', say('error.forbidden'));
    const origin = req.get('origin');
    if (origin && !allowedOrigins(config, config.port || req.socket.localPort).has(origin))
      throw new HttpError(403, 'bad_origin', say('error.origin'));
    next();
  };
}
