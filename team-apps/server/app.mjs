/* The express application, built from parts that can be replaced in tests. */
import express from 'express';
import helmet from 'helmet';
import { existsSync } from 'node:fs';
import { join, sep } from 'node:path';
import { requireAdmin, requirePortalClient } from './http/guards.mjs';
import { errorHandler } from './http/errors.mjs';
import { loadSession } from './http/session.mjs';
import { createThrottle } from './http/throttle.mjs';
import { HttpError } from './lib/http-error.mjs';
import { say } from './messages/index.mjs';
import { mountAccount } from './routes/account.mjs';
import { mountApps } from './routes/apps.mjs';
import { mountDevices } from './routes/devices.mjs';
import { mountHealth } from './routes/health.mjs';
import { mountImports } from './routes/imports.mjs';
import { mountJobs } from './routes/jobs.mjs';
import { mountOperations } from './routes/operations.mjs';
import { mountPairing } from './routes/pairing.mjs';
import { mountSession } from './routes/session.mjs';
import { mountState } from './routes/state.mjs';
import { mountTeam } from './routes/team.mjs';

const routes = [
  mountHealth,
  mountSession,
  mountAccount,
  mountState,
  mountJobs,
  mountDevices,
  mountPairing,
  mountApps,
  mountTeam,
  mountOperations,
];

const securityHeaders = (config) =>
  helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        fontSrc: ["'self'"],
        imgSrc: ["'self'", 'data:', 'blob:'],
        connectSrc: ["'self'"],
        // Over plain HTTP on the local network this would send every file to HTTPS.
        upgradeInsecureRequests: config.production ? [] : null,
      },
    },
  });

/* The built web app. Hashed files under /assets never change, so they are kept for a year. */
function serveWeb(app, distDir) {
  const index = join(distDir, 'index.html');
  if (!existsSync(index)) return;
  app.use(
    express.static(distDir, {
      setHeaders(res, path) {
        const hashed = path.startsWith(join(distDir, 'assets') + sep);
        res.set('Cache-Control', hashed ? 'public, max-age=31536000, immutable' : 'no-cache');
      },
    }),
  );
  app.use('/assets', (req, res) => res.status(404).end());
  app.get('/{*path}', (req, res) => {
    res.set('Cache-Control', 'no-cache').sendFile(index, { dotfiles: 'allow' });
  });
}

export function createApp({ config, db, services }) {
  const app = express();
  if (config.trustProxy) app.set('trust proxy', config.trustProxy);
  app.disable('x-powered-by');
  app.use(securityHeaders(config));
  app.use(
    '/api',
    (req, res, next) => {
      res.set('Cache-Control', 'no-store');
      next();
    },
    express.json({ limit: '64kb' }),
    requirePortalClient(config),
    loadSession(db),
  );
  const context = { config, db, throttle: createThrottle(), ...services };
  for (const mount of routes) mount(app, context);
  mountImports(app, { imports: services.imports, requireAdmin });
  app.use('/api', () => {
    throw new HttpError(404, 'not_found', say('error.route'));
  });
  serveWeb(app, config.distDir);
  app.use(errorHandler);
  return app;
}
