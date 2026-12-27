import 'dotenv/config';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import {
  createReadStream,
  createWriteStream,
  existsSync,
  statSync,
  openSync,
  readSync,
  closeSync,
  appendFileSync,
  renameSync,
  mkdirSync,
  mkdtempSync,
  unlinkSync,
  rmdirSync,
} from 'node:fs';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { pipeline } from 'node:stream/promises';
import { once } from 'node:events';
import { resolve, relative, dirname, join, isAbsolute } from 'node:path';
import { tmpdir } from 'node:os';
import { BACKUP_MAGIC, readEnv } from '../server/config/legacy.mjs';
const run = promisify(execFile),
  magic = Buffer.from(BACKUP_MAGIC);
const args = Object.fromEntries(
  process.argv.slice(3).map((arg) => {
    const i = arg.indexOf('=');
    return [arg.slice(0, i), arg.slice(i + 1)];
  }),
);
const key = Buffer.from(readEnv('BACKUP_KEY', ''), 'base64');
if (key.length !== 32)
  throw new Error('Set a separate 32-byte base64 SIDEWAKE_BACKUP_KEY before backup or restore.');
try {
  const response = await fetch(`http://127.0.0.1:${process.env.PORT || 4311}/api/health`, {
    signal: AbortSignal.timeout(1500),
  });
  if (response.ok) throw new Error('ONLINE');
} catch (error) {
  if (error.message === 'ONLINE')
    throw new Error('Stop the portal and engine before backing up or restoring data.');
}

if (process.argv[2] === 'backup') {
  if (!args['--source'] || !args['--output'])
    throw new Error('backup --source=DATA_DIRECTORY --output=OUTSIDE_DATA.backup');
  const source = resolve(args['--source']),
    output = resolve(args['--output']);
  if (!statSync(source).isDirectory() || existsSync(output) || existsSync(`${output}.part`))
    throw new Error('Source must exist and output must be a new file.');
  const inside = relative(source, output);
  if (!inside.startsWith('..') && !isAbsolute(inside))
    throw new Error('Backup output must be outside its source directory.');
  mkdirSync(dirname(output), { recursive: true });
  const nonce = randomBytes(12),
    cipher = createCipheriv('aes-256-gcm', key, nonce);
  cipher.setAAD(magic);
  const stream = createWriteStream(`${output}.part`, { flags: 'wx', mode: 0o600 });
  stream.write(Buffer.concat([magic, nonce]));
  const tar = spawn('tar', ['-C', source, '-cf', '-', '.'], {
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  tar.stderr.resume();
  const exited = once(tar, 'exit');
  await pipeline(tar.stdout, cipher, stream);
  const [code] = await exited;
  if (code !== 0)
    throw new Error('Archive creation failed. The partial file has not been promoted to a backup.');
  appendFileSync(`${output}.part`, cipher.getAuthTag());
  renameSync(`${output}.part`, output);
  console.log(`Encrypted backup created: ${output}`);
} else if (process.argv[2] === 'restore') {
  if (!args['--input'] || !args['--target'])
    throw new Error('restore --input=FILE.backup --target=NEW_DIRECTORY');
  const input = resolve(args['--input']),
    target = resolve(args['--target']);
  if (existsSync(target))
    throw new Error(
      'Restore target must be a NEW directory. Existing data will never be overwritten.',
    );
  const size = statSync(input).size;
  if (size < magic.length + 28) throw new Error('Invalid backup');
  const handle = openSync(input, 'r'),
    header = Buffer.alloc(magic.length + 12),
    tag = Buffer.alloc(16);
  try {
    readSync(handle, header, 0, header.length, 0);
    readSync(handle, tag, 0, 16, size - 16);
  } finally {
    closeSync(handle);
  }
  if (!header.subarray(0, magic.length).equals(magic)) throw new Error('Unknown backup format');
  const temp = mkdtempSync(join(tmpdir(), 'sidewake-restore-')),
    archive = join(temp, 'authenticated.tar');
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, header.subarray(magic.length));
    decipher.setAAD(magic);
    decipher.setAuthTag(tag);
    // Authentication must finish BEFORE any archive entry is extracted.
    await pipeline(
      createReadStream(input, { start: header.length, end: size - 17 }),
      decipher,
      createWriteStream(archive, { flags: 'wx', mode: 0o600 }),
    );
    const { stdout } = await run('tar', ['-tf', archive], {
      maxBuffer: 16 * 1024 * 1024,
      windowsHide: true,
    });
    for (const name of stdout.split(/\r?\n/).filter(Boolean))
      if (/^[\\/]|^[a-zA-Z]:/.test(name) || name.split(/[\\/]/).includes('..'))
        throw new Error('Unsafe backup archive path');
    mkdirSync(target, { recursive: true, mode: 0o700 });
    await run('tar', ['--no-same-owner', '--no-same-permissions', '-xf', archive, '-C', target], {
      windowsHide: true,
      maxBuffer: 1024 * 1024,
    });
    console.log(`Backup restored into a new directory: ${target}`);
  } finally {
    if (existsSync(archive)) unlinkSync(archive);
    rmdirSync(temp);
  }
} else throw new Error('Use backup or restore.');
