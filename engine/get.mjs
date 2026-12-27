/* Puts the engine program in engine/bin: the ready build of this project's release, else a build
   from source. `node engine/get.mjs [--build]` (--build never takes the ready one). */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { additions } from './changes.mjs';
import { download, prepareSource, readEngine, tarProgram } from './source.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const WINDOWS = process.platform === 'win32';
export const PROGRAM = WINDOWS ? 'altkeeper.exe' : 'altkeeper';

/* Changes when anything that goes into the program changes. */
export function engineVersion(engineDir = HERE) {
  const engine = readEngine(engineDir);
  const hash = createHash('sha256').update(engine.digest);
  for (const name of ['changes.mjs', ...additions.map((item) => `additions/${item.from}`)])
    // A checkout with Windows line endings is still the same source.
    hash.update(readFileSync(join(engineDir, name), 'utf8').replaceAll('\r\n', '\n'));
  return `${engine.version}-${hash.digest('hex').slice(0, 12)}`;
}

const versionIn = (folder) => {
  try {
    return readFileSync(join(folder, 'version.txt'), 'utf8').trim();
  } catch {
    return '';
  }
};

const appVersion = (root) =>
  JSON.parse(readFileSync(join(root, 'team-apps', 'package.json'), 'utf8')).version;

/* The release's build, unpacked into `staging`; false when there is none that fits. */
async function readyBuild({ releases, version, root, staging, fetchImpl, log }) {
  const os = { win32: 'windows', linux: 'linux' }[process.platform];
  if (!os || !['x64', 'arm64'].includes(process.arch)) return false;
  const name = `sidewake-engine-${os}-${process.arch}.tar.gz`;
  const base = `${releases}/v${appVersion(root)}`;
  try {
    const sums = (await download(`${base}/SHA256SUMS`, fetchImpl)).toString('utf8');
    const expected = sums
      .split('\n')
      .map((line) => line.trim().split(/\s+\*?/))
      .find((parts) => parts[1] === name)?.[0];
    if (!expected) return false;
    log(`Downloading the engine (${name}); the first time can take several minutes.`);
    const bytes = await download(`${base}/${name}`, fetchImpl);
    if (createHash('sha256').update(bytes).digest('hex') !== expected)
      throw new Error('its checksum does not match SHA256SUMS');
    const archive = join(dirname(staging), name);
    writeFileSync(archive, bytes);
    execFileSync(tarProgram(), ['-xzf', archive, '-C', staging], { windowsHide: true });
    if (versionIn(staging) !== version || !existsSync(join(staging, PROGRAM)))
      throw new Error('it was built from a different engine source');
    return true;
  } catch (error) {
    log(`No ready engine from the release: ${error.message}`);
    // Whatever was unpacked must not end up next to a fresh build.
    rmSync(staging, { recursive: true, force: true });
    mkdirSync(staging);
    return false;
  }
}

export function findCargo(root, env = process.env, home = homedir()) {
  const name = WINDOWS ? 'cargo.exe' : 'cargo';
  const folders = [...(env.PATH ?? env.Path ?? '').split(delimiter), join(home, '.cargo', 'bin')];
  const found = folders.filter(Boolean).find((folder) => existsSync(join(folder, name)));
  if (found) return { cargo: join(found, name), env: {} };
  // The toolchain kept inside the project, without any system setting.
  const cache = join(root, '.build-cache');
  const cached = join(cache, 'cargo', 'bin', name);
  if (!existsSync(cached)) return null;
  return {
    cargo: cached,
    env: { RUSTUP_HOME: join(cache, 'rustup'), CARGO_HOME: join(cache, 'cargo') },
  };
}

async function buildFromSource({ root, staging, engineDir, version, log }) {
  const tools = findCargo(root);
  if (!tools)
    throw new Error(
      'Cannot build the engine: cargo was not found. Install Rust from https://rustup.rs and ' +
        `${WINDOWS ? 'the Visual Studio C++ Build Tools' : 'build-essential'}, then run this again. ` +
        'A published release of this project also comes with a ready build.',
    );
  const cache = join(root, '.build-cache');
  const source = join(cache, 'engine-source');
  const target = resolve(process.env.CARGO_TARGET_DIR || join(cache, 'engine-target'));
  const keepTarget = existsSync(target);
  log('Building the engine from source; the first time takes several minutes.');
  rmSync(source, { recursive: true, force: true });
  await prepareSource(source, { engineDir });
  execFileSync(tools.cargo, ['build', '--release', '--locked'], {
    cwd: source,
    stdio: 'inherit',
    windowsHide: true,
    env: {
      ...process.env,
      ...tools.env,
      CARGO_TARGET_DIR: target,
      // The program then runs without the Visual C++ redistributable.
      CARGO_TARGET_X86_64_PC_WINDOWS_MSVC_RUSTFLAGS: '-C target-feature=+crt-static',
    },
  });
  copyFileSync(join(target, 'release', PROGRAM), join(staging, PROGRAM));
  // The MIT licence of AltKeeper requires that these travel with the program.
  copyFileSync(join(source, 'LICENSE'), join(staging, 'ALTKEEPER-LICENSE'));
  copyFileSync(
    join(source, 'THIRD-PARTY-NOTICES.md'),
    join(staging, 'ALTKEEPER-THIRD-PARTY-NOTICES.md'),
  );
  writeFileSync(join(staging, 'version.txt'), `${version}\n`);
  rmSync(source, { recursive: true, force: true });
  if (!keepTarget) rmSync(target, { recursive: true, force: true });
}

/* Returns the path of the program. `builder` is replaced by the tests. */
export async function getEngine({
  build = false,
  engineDir = HERE,
  root = resolve(engineDir, '..'),
  fetchImpl,
  builder = buildFromSource,
  log = console.log,
} = {}) {
  const bin = join(engineDir, 'bin');
  const program = join(bin, PROGRAM);
  const version = engineVersion(engineDir);
  if (existsSync(program) && versionIn(bin) === version) return program;
  const cache = join(root, '.build-cache');
  mkdirSync(cache, { recursive: true });
  const temp = mkdtempSync(join(cache, 'engine-new-'));
  try {
    const staging = join(temp, 'bin');
    mkdirSync(staging);
    const { releases } = readEngine(engineDir);
    const ready =
      !build && (await readyBuild({ releases, version, root, staging, fetchImpl, log }));
    if (!ready) await builder({ root, staging, engineDir, version, log });
    if (!WINDOWS) chmodSync(join(staging, PROGRAM), 0o755);
    // Swapped only now, so a stopped download or build leaves nothing half done.
    const old = join(temp, 'old');
    if (existsSync(bin)) renameSync(bin, old);
    try {
      renameSync(staging, bin);
    } catch (error) {
      if (existsSync(old)) renameSync(old, bin);
      throw error;
    }
  } catch (error) {
    // Starting with yesterday's engine beats not starting; an asked-for build must not hide this.
    if (build || !existsSync(program)) throw error;
    log(`The engine could not be updated, so the one already here is used: ${error.message}`);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
  return program;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    console.log(`Engine: ${await getEngine({ build: process.argv.includes('--build') })}`);
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}
