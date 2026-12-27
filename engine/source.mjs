/* Downloads the pinned AltKeeper source and turns it into the Sidewake engine's source.
   `node engine/source.mjs <new or empty folder>`. No npm packages: Docker runs this first. */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import changes, { additions } from './changes.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));

export const readEngine = (engineDir = HERE) =>
  JSON.parse(readFileSync(join(engineDir, 'engine.json'), 'utf8'));

// Git's tar reads "C:" as a host name, so Windows must use its own.
export const tarProgram = () =>
  process.platform === 'win32'
    ? join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe')
    : 'tar';

/* Over the unpacked files, because GitHub does not promise byte-stable archives. */
export function digestOf(root) {
  const names = [];
  const walk = (folder) => {
    for (const item of readdirSync(join(root, folder), { withFileTypes: true })) {
      const name = folder ? `${folder}/${item.name}` : item.name;
      if (item.isDirectory()) walk(name);
      else names.push(name);
    }
  };
  walk('');
  const hash = createHash('sha256');
  for (const name of names.sort()) {
    const bytes = readFileSync(join(root, name));
    // The length keeps one file's end from passing as the next one's name.
    hash.update(`${name}\0${bytes.length}\0`).update(bytes);
  }
  return hash.digest('hex');
}

export function checkDigest(root, expected) {
  const actual = digestOf(root);
  if (actual !== expected)
    throw new Error(
      `The downloaded engine source is not the pinned one (expected ${expected}, got ${actual}).`,
    );
}

export function applyChanges(root, list = changes) {
  for (const { file, find, put } of list) {
    const path = join(root, file);
    const parts = readFileSync(path, 'utf8').split(find);
    if (parts.length !== 2)
      throw new Error(
        `Cannot change ${file}: expected one match, found ${parts.length - 1} of ` +
          JSON.stringify(find.trim().split('\n')[0]),
      );
    writeFileSync(path, parts.join(put));
  }
}

export async function download(url, fetchImpl = fetch) {
  const response = await fetchImpl(url, { signal: AbortSignal.timeout(10 * 60 * 1000) });
  if (!response.ok) throw new Error(`Download failed (HTTP ${response.status}): ${url}`);
  return Buffer.from(await response.arrayBuffer());
}

export async function prepareSource(destination, { engineDir = HERE, fetchImpl } = {}) {
  const target = resolve(destination);
  mkdirSync(target, { recursive: true });
  if (readdirSync(target).length) throw new Error(`The folder is not empty: ${target}`);
  const engine = readEngine(engineDir);
  const temp = mkdtempSync(join(tmpdir(), 'sidewake-source-'));
  try {
    const archive = join(temp, 'source.tar.gz');
    writeFileSync(archive, await download(engine.source, fetchImpl));
    const unpacked = join(temp, 'source');
    mkdirSync(unpacked);
    execFileSync(tarProgram(), ['-xzf', archive, '-C', unpacked, '--strip-components=1'], {
      stdio: ['ignore', 'ignore', 'inherit'],
      windowsHide: true,
    });
    checkDigest(unpacked, engine.digest);
    cpSync(unpacked, target, { recursive: true });
    for (const { from, to } of additions)
      cpSync(join(engineDir, 'additions', from), join(target, to));
    applyChanges(target);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
  return target;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (!process.argv[2]) {
    console.error('Usage: node engine/source.mjs <new or empty folder>');
    process.exit(1);
  }
  try {
    console.log(`Engine source ready: ${await prepareSource(process.argv[2])}`);
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}
