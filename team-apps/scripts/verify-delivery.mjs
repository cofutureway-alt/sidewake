import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { once } from 'node:events';
import { resolve, join } from 'node:path';
import { mkdtempSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { DATABASE_FILE } from '../server/config/legacy.mjs';

if (process.platform !== 'win32')
  throw new Error('This check validates the Windows delivery on Windows.');
const run = promisify(execFile);
const zip = resolve(process.argv[2] || 'deliveries/Sidewake-2.0.0-Windows.zip');
const root = mkdtempSync(join(tmpdir(), 'sidewake-delivery-'));
await run('tar', ['-xf', zip, '-C', root], { windowsHide: true, maxBuffer: 1024 * 1024 });
const delivery = join(root, 'Sidewake'),
  app = join(delivery, 'app'),
  node = join(delivery, 'node.exe');
if (!existsSync(node)) throw new Error('Bundled Node runtime is missing.');
await run(node, ['scripts/init-local.mjs'], { cwd: app, windowsHide: true });
const child = spawn(node, ['scripts/start-stack.mjs'], {
  cwd: app,
  windowsHide: true,
  env: {
    ...process.env,
    NODE_ENV: 'test',
    PORT: '4337',
    ALTKEEPER_URL: 'http://127.0.0.1:8797',
    SMTP_HOST: '',
  },
  stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
});
let log = '',
  started = false;
child.stdout.on('data', (value) => {
  const text = value.toString();
  log += text;
  if (text.includes('http://127.0.0.1:4337')) started = true;
});
child.stderr.on('data', (value) => {
  log += value.toString();
});
try {
  const until = Date.now() + 90000;
  let ready = false;
  while (Date.now() < until) {
    if (child.exitCode !== null)
      throw new Error(`Bundled stack stopped early: ${log.slice(-1500)}`);
    if (started)
      try {
        const response = await fetch('http://127.0.0.1:4337/api/session', {
          signal: AbortSignal.timeout(1500),
        });
        const session = await response.json();
        if ((session.setup_required ?? session.setupRequired) === true && session.user === null) {
          ready = true;
          break;
        }
      } catch {
        /* startup */
      }
    await new Promise((accept) => setTimeout(accept, 300));
  }
  if (!ready) throw new Error(`Bundled stack did not become ready: ${log.slice(-1500)}`);
  const db = new DatabaseSync(join(app, '.data', DATABASE_FILE), { readOnly: true });
  const counts = db
    .prepare(
      'SELECT (SELECT count(*) FROM users) AS users,(SELECT count(*) FROM apps) AS apps,(SELECT count(*) FROM devices) AS devices',
    )
    .get();
  db.close();
  if (Object.values(counts).some((value) => value !== 0))
    throw new Error('Delivery must start without sample records or accounts.');
  // It has a window and no self test, so only its presence is checked.
  const exe = readFileSync(join(app, 'connector/bin/Sidewake-Connector.exe'));
  if (exe.subarray(0, 2).toString() !== 'MZ')
    throw new Error('Bundled connector is not a Windows program.');
  const result = {
    bundled_runtime_and_engine: true,
    first_setup_required: true,
    initial_counts: counts,
    connector_included: true,
    physical_iphone_tested: false,
    extracted_root: delivery,
  };
  console.log(JSON.stringify(result, null, 2));
} finally {
  if (child.connected) child.send({ type: 'shutdown' });
  if (child.exitCode === null) {
    await Promise.race([once(child, 'exit'), new Promise((accept) => setTimeout(accept, 10000))]);
    if (child.exitCode === null) child.kill();
  }
}
