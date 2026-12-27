/* Wires the services together. Tests pass their own engine or mail transport. */
import { JobWorker } from '../jobs/worker.mjs';
import { useNetworkMode } from '../messages/index.mjs';
import { createAccountCache } from './accounts.mjs';
import { createCatalog } from './catalog.mjs';
import { createEngine } from './engine.mjs';
import { createEventLog } from './events.mjs';
import { createImports } from './imports.mjs';
import { MailWorker } from './mail.mjs';
import { createViews } from './views.mjs';
import { VpnService } from './vpn.mjs';

export function createServices({ config, db, engine, transport, interval, now = Date.now }) {
  const { paths, masterKey: key } = config;
  useNetworkMode(config.vpn.mode);
  const event = createEventLog(db);
  const accounts = createAccountCache({ now });
  const vpn = new VpnService({ db, root: paths.root, key, config: config.vpn });
  const worker = new JobWorker({
    db,
    key,
    vpn,
    event,
    accounts,
    engine: engine ?? createEngine(config.engine),
    interval,
    now,
  });
  const mail = new MailWorker({ db, smtp: config.smtp, transport });
  const catalog = createCatalog({ db, paths, event });
  const imports = createImports({ db, paths, catalog, config, event });
  const views = createViews({ db, vpn, worker, mail, now });
  return { event, accounts, vpn, worker, mail, catalog, imports, views };
}
