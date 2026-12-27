import { readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
function files(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((item) =>
    item.isDirectory()
      ? files(join(dir, item.name))
      : item.name.endsWith('.mjs')
        ? [join(dir, item.name)]
        : [],
  );
}
for (const path of [...files('server'), ...files('scripts'), ...files('tests')]) {
  const result = spawnSync(process.execPath, ['--check', path], {
    stdio: 'inherit',
    windowsHide: true,
  });
  if (result.status !== 0) process.exit(result.status || 1);
}
const result = spawnSync(process.execPath, ['node_modules/typescript/bin/tsc', '-b'], {
  stdio: 'inherit',
  windowsHide: true,
});
process.exit(result.status || 0);
