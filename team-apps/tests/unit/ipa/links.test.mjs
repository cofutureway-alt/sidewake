import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeLink } from '../../../server/ipa/links.mjs';
import { fileNameFrom, sanitizeFileName } from '../../../server/ipa/file-name.mjs';

test('share links become direct links', () => {
  assert.equal(
    normalizeLink('https://www.dropbox.com/scl/fi/abc/App.ipa?rlkey=k&dl=0'),
    'https://www.dropbox.com/scl/fi/abc/App.ipa?rlkey=k&dl=1',
  );
  const drive =
    'https://drive.usercontent.google.com/download?id=AbC_1-2&export=download&confirm=t';
  for (const link of [
    'https://drive.google.com/file/d/AbC_1-2/view?usp=sharing',
    'https://drive.google.com/open?id=AbC_1-2',
    'https://drive.google.com/uc?id=AbC_1-2&export=download',
  ])
    assert.equal(normalizeLink(link), drive);
  assert.equal(
    normalizeLink('https://github.com/o/r/blob/main/dist/App.ipa'),
    'https://github.com/o/r/raw/main/dist/App.ipa',
  );
  assert.equal(normalizeLink(' https://example.com/a.ipa?t=1 '), 'https://example.com/a.ipa?t=1');
});

test('refuses links that cannot be downloaded', () => {
  for (const [link, message] of [
    ['ftp://example.com/a.ipa', /http/],
    ['file:///etc/passwd', /http/],
    ['example.com/a.ipa', /complete link/],
    ['https://user:pw@example.com/a.ipa', /password/],
    ['https:///a.ipa', /server name|complete link/],
    ['https://', /complete link/],
  ])
    assert.throws(() => normalizeLink(link), { message }, link);
});

test('file names come from the header or the path and are made safe', () => {
  const url = 'https://example.com/files/My%20App.ipa?x=1';
  assert.equal(fileNameFrom(undefined, url), 'My App.ipa');
  assert.equal(fileNameFrom('attachment; filename="a b.ipa"', url), 'a b.ipa');
  assert.equal(fileNameFrom('attachment; filename=plain.ipa; size=1', url), 'plain.ipa');
  assert.equal(
    fileNameFrom('attachment; filename="x.ipa"; filename*=UTF-8\'\'Caf%C3%A9%20%231.ipa', url),
    'Caf\u00e9 #1.ipa',
  );
  const latin = Buffer.from('\u00fcber.ipa').toString('latin1');
  assert.equal(fileNameFrom(`attachment; filename="${latin}"`, url), '\u00fcber.ipa');
  assert.equal(fileNameFrom('attachment; filename="../../etc/pass?wd"', url), 'passwd');
  assert.equal(sanitizeFileName('..'), 'app.ipa');
  assert.equal(sanitizeFileName(`${'a'.repeat(400)}.ipa`).length, 180);
});
