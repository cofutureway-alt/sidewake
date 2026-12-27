import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  applyChanges,
  checkDigest,
  digestOf,
  readEngine,
  tarProgram,
} from '../../../engine/source.mjs';
import { PROGRAM, engineVersion, getEngine } from '../../../engine/get.mjs';

const ENGINE = resolve(dirname(fileURLToPath(import.meta.url)), '../../../engine');

function temp(t) {
  const dir = mkdtempSync(join(tmpdir(), 'sidewake-engine-unit-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const RELEASES = 'https://releases.invalid';

/* A throwaway copy of engine/ inside a root, so nothing real is read, replaced or asked. */
function project(t) {
  const root = temp(t);
  const engineDir = join(root, 'engine');
  mkdirSync(engineDir);
  for (const name of ['engine.json', 'changes.mjs', 'additions'])
    cpSync(join(ENGINE, name), join(engineDir, name), { recursive: true });
  writeFileSync(
    join(engineDir, 'engine.json'),
    JSON.stringify({ ...readEngine(ENGINE), releases: RELEASES }),
  );
  mkdirSync(join(root, 'team-apps'));
  writeFileSync(join(root, 'team-apps/package.json'), '{"version":"9.9.9"}');
  return { root, engineDir, bin: join(engineDir, 'bin') };
}

function install(bin, version) {
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, PROGRAM), 'old');
  writeFileSync(join(bin, 'version.txt'), `${version}\n`);
}

const builds =
  (calls) =>
  async ({ staging, engineDir }) => {
    calls.push(staging);
    writeFileSync(join(staging, PROGRAM), 'new');
    writeFileSync(join(staging, 'version.txt'), engineVersion(engineDir));
  };

const offline = async () => {
  throw new Error('offline');
};

test('an edit needs exactly one match', (t) => {
  const dir = temp(t);
  writeFileSync(join(dir, 'a.rs'), 'one two two');
  const change = (find) => [{ file: 'a.rs', find, put: '$& done' }];
  assert.throws(() => applyChanges(dir, change('three')), /a\.rs: expected one match, found 0/);
  assert.throws(() => applyChanges(dir, change('two')), /a\.rs: expected one match, found 2/);
  applyChanges(dir, change('one'));
  // Replacement patterns of String.replace must not be expanded.
  assert.equal(readFileSync(join(dir, 'a.rs'), 'utf8'), '$& done two two');
});

test('the digest covers names and contents', (t) => {
  const dir = temp(t);
  mkdirSync(join(dir, 'src'));
  writeFileSync(join(dir, 'src/a'), 'x');
  const before = digestOf(dir);
  assert.doesNotThrow(() => checkDigest(dir, before));
  writeFileSync(join(dir, 'src/a'), 'y');
  assert.throws(() => checkDigest(dir, before), /not the pinned one/);
  writeFileSync(join(dir, 'src/a'), 'x');
  cpSync(join(dir, 'src/a'), join(dir, 'src/b'));
  assert.notEqual(digestOf(dir), before);
});

test('the version follows the source, not the line endings', (t) => {
  const { engineDir } = project(t);
  const version = engineVersion(engineDir);
  assert.match(version, /^0\.5\.8-[0-9a-f]{12}$/);
  const file = join(engineDir, 'additions/vault.rs');
  const text = readFileSync(file, 'utf8').replaceAll('\r\n', '\n');
  writeFileSync(file, text.replaceAll('\n', '\r\n'));
  assert.equal(engineVersion(engineDir), version);
  writeFileSync(file, `${text}// changed\n`);
  assert.notEqual(engineVersion(engineDir), version);
});

test('a current program is used without building or saying anything', async (t) => {
  const { engineDir, bin } = project(t);
  install(bin, engineVersion(engineDir));
  const calls = [];
  const said = [];
  const program = await getEngine({
    engineDir,
    builder: builds(calls),
    fetchImpl: offline,
    log: (line) => said.push(line),
  });
  assert.equal(program, join(bin, PROGRAM));
  assert.deepEqual([calls, said], [[], []]);
});

test('an outdated program is replaced, and kept when that fails', async (t) => {
  const { root, engineDir, bin } = project(t);
  install(bin, 'older');
  const said = [];
  const failing = async () => {
    throw new Error('no cargo here');
  };
  const log = (line) => said.push(line);
  await getEngine({ engineDir, builder: failing, fetchImpl: offline, log });
  assert.equal(readFileSync(join(bin, PROGRAM), 'utf8'), 'old');
  assert.match(said.join('\n'), /already here is used: no cargo here/);
  await assert.rejects(getEngine({ engineDir, builder: failing, build: true, log }), /no cargo/);

  const calls = [];
  await getEngine({ engineDir, builder: builds(calls), fetchImpl: offline, log });
  assert.equal(calls.length, 1);
  assert.equal(readFileSync(join(bin, PROGRAM), 'utf8'), 'new');
  assert.deepEqual(readdirSync(join(root, '.build-cache')), []);
});

test('without a program a failure is reported and leaves nothing behind', async (t) => {
  const { engineDir, bin } = project(t);
  const failing = async ({ staging }) => {
    writeFileSync(join(staging, PROGRAM), 'half');
    throw new Error('stopped');
  };
  const log = () => {};
  await assert.rejects(
    getEngine({ engineDir, builder: failing, fetchImpl: offline, log }),
    /stopped/,
  );
  assert.equal(existsSync(bin), false);
});

test(
  'the ready build is used only when its checksum and its version fit',
  { skip: !['win32', 'linux'].includes(process.platform) },
  async (t) => {
    const name = `sidewake-engine-${process.platform === 'win32' ? 'windows' : 'linux'}-${process.arch}.tar.gz`;
    const release = (version) => {
      const dir = temp(t);
      const files = join(dir, 'files');
      mkdirSync(files);
      writeFileSync(join(files, PROGRAM), 'ready');
      writeFileSync(join(files, 'version.txt'), `${version}\n`);
      execFileSync(tarProgram(), ['-czf', join(dir, name), '-C', files, PROGRAM, 'version.txt']);
      return readFileSync(join(dir, name));
    };
    const attempt = async ({ archive, sum, build = false }) => {
      const { engineDir, bin } = project(t);
      // Made once: a second archive would carry other file times and so another checksum.
      const bytes = archive(engineVersion(engineDir));
      const asked = [];
      const fetchImpl = async (url) => {
        asked.push(url.replace(`${RELEASES}/v9.9.9/`, ''));
        const hash = sum ?? createHash('sha256').update(bytes).digest('hex');
        return new Response(url.endsWith('SHA256SUMS') ? `${hash}  ${name}\n` : bytes);
      };
      await getEngine({ engineDir, build, fetchImpl, builder: builds([]), log: () => {} });
      return { asked, program: readFileSync(join(bin, PROGRAM), 'utf8') };
    };

    const good = await attempt({ archive: release });
    assert.deepEqual(good, { asked: ['SHA256SUMS', name], program: 'ready' });
    const damaged = await attempt({ archive: release, sum: '0'.repeat(64) });
    assert.equal(damaged.program, 'new');
    const other = await attempt({ archive: () => release('0.5.8-another') });
    assert.equal(other.program, 'new');
    const asked = await attempt({ archive: release, build: true });
    assert.deepEqual(asked, { asked: [], program: 'new' });
  },
);
