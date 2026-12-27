/* The one command for a local start: keys, engine, web build when missing, then start. */
import { execSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import './init-local.mjs';

await import('dotenv/config');
const { requireEngine } = await import('../server/config/engine-path.mjs');
const { readEnv } = await import('../server/config/legacy.mjs');
// A program named in the settings is the user's own: leave it alone.
if (!readEnv('ENGINE_BIN', '')) {
  const { getEngine } = await import('../../engine/get.mjs');
  // requireEngine() below says what to do when there is no program at all.
  await getEngine().catch((error) => console.error(error.message));
}
requireEngine();
if (!existsSync('dist/index.html')) execSync('npm run build', { stdio: 'inherit' });
await import('./start-stack.mjs');
