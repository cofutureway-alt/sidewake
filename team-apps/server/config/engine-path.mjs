/* Where the engine program is: the setting, else the one `engine/get.mjs` puts there. The Windows
   bundle uses the same place. */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { readEnv } from './legacy.mjs';

function enginePath(env = process.env) {
  const program = process.platform === 'win32' ? 'altkeeper.exe' : 'altkeeper';
  return resolve(readEnv('ENGINE_BIN', `../engine/bin/${program}`, env));
}

export function requireEngine() {
  const path = enginePath();
  if (existsSync(path)) return path;
  console.error(`The engine program is missing: ${path}
Get it: run "npm run engine" in team-apps. If you already have the program, set
SIDEWAKE_ENGINE_BIN to it in team-apps/.env.`);
  process.exit(1);
}
