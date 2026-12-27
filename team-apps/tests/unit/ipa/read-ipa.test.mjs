import { test } from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { readIpa } from '../../../server/ipa/read-ipa.mjs';
import { decodeCgbi, isCgbi } from '../../../server/ipa/cgbi.mjs';
import { readPlist } from '../../../server/ipa/plist.mjs';
import { pngChunk } from '../../../server/ipa/png.mjs';
import {
  binaryPlistOf,
  buildIpa,
  buildZip,
  makePng,
  toCgbi,
  xmlPlist,
} from '../../helpers/sample-ipa.mjs';
import { temporary } from './support.mjs';

const APP = 'Payload/A.app/';
const base = {
  CFBundleIdentifier: 'com.example.a',
  CFBundleExecutable: 'Exec',
  CFBundleShortVersionString: '2.1',
  CFBundleVersion: '7',
};
const ipa = (info, extra = [], options) =>
  buildZip([{ name: `${APP}Info.plist`, data: xmlPlist(info) }, ...extra], options);
const read = (t, data) => readIpa(temporary(t).file(data));
const colour = (rgba) => makePng(32, () => rgba);

async function centre(png) {
  const { data, info } = await sharp(png).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const at = (256 * info.width + 256) * 4;
  return { width: info.width, height: info.height, rgba: [...data.subarray(at, at + 4)] };
}

for (const binaryPlist of [false, true])
  test(`reads a ${binaryPlist ? 'binary' : 'XML'} plist IPA`, async (t) => {
    const found = await read(
      t,
      buildIpa({
        name: 'Caf\u00e9 Team',
        bundle: 'com.example.cafe',
        version: '3.2',
        build: '41',
        minIos: '17.0',
        extensions: ['Widget', 'Share'],
        icon: colour([10, 20, 30, 255]),
        binaryPlist,
      }),
    );
    const { icon, ...details } = found;
    assert.deepEqual(details, {
      name: 'Caf\u00e9 Team',
      bundle: 'com.example.cafe',
      version: '3.2',
      build: '41',
      minIos: '17.0',
      extensions: ['Share', 'Widget'],
      developer: null,
      category: null,
    });
    assert.deepEqual(await centre(icon), { width: 512, height: 512, rgba: [10, 20, 30, 255] });
  });

test('falls back past empty names and build variables', async (t) => {
  const found = await read(
    t,
    ipa({ ...base, CFBundleDisplayName: '$(PRODUCT_NAME)', CFBundleName: ' ' }),
  );
  assert.equal(found.name, 'Exec');
  const variable = await read(
    t,
    ipa({ ...base, CFBundleShortVersionString: '$(MARKETING_VERSION)' }),
  );
  assert.equal(variable.version, '7');
});

test('takes developer and category from the store metadata', async (t) => {
  const store = binaryPlistOf({ artistName: 'Example Studio', genre: 'Social Networking' });
  const found = await read(t, ipa(base, [{ name: 'iTunesMetadata.plist', data: store }]));
  assert.equal(found.developer, 'Example Studio');
  assert.equal(found.category, 'Communication');
});

test('CgBI round trip keeps colours and alpha', async () => {
  const pixel = (x) => (x < 4 ? [200, 100, 50, 255] : x < 8 ? [240, 120, 60, 128] : [9, 9, 9, 0]);
  const crushed = toCgbi(makePng(12, pixel, 3));
  assert.equal(isCgbi(crushed), true);
  await assert.rejects(sharp(crushed).raw().toBuffer());
  const { data } = await sharp(await decodeCgbi(crushed))
    .raw()
    .toBuffer({ resolveWithObject: true });
  assert.deepEqual([...data.subarray(0, 4)], [200, 100, 50, 255]);
  const half = [...data.subarray(16, 20)];
  [240, 120, 60, 128].forEach((value, i) => assert.ok(Math.abs(half[i] - value) <= 1, `${half}`));
  assert.deepEqual([...data.subarray(32, 36)], [0, 0, 0, 0]);
});

test('an unsupported CgBI variant is skipped for the next candidate', async (t) => {
  const interlaced = toCgbi(makePng(120));
  interlaced[interlaced.indexOf('IHDR') + 16] = 1;
  assert.equal(await decodeCgbi(interlaced), null);
  const found = await read(
    t,
    ipa({ ...base, CFBundleIconFiles: ['Icon'] }, [
      { name: `${APP}Icon@3x.png`, data: interlaced },
      { name: `${APP}Icon.png`, data: colour([1, 2, 3, 255]) },
    ]),
  );
  assert.deepEqual((await centre(found.icon)).rgba, [1, 2, 3, 255]);
});

test('picks the largest icon by real pixel size, crushed or not', async (t) => {
  const found = await read(
    t,
    ipa({ ...base, CFBundleIcons: { CFBundlePrimaryIcon: { CFBundleIconFiles: ['Logo'] } } }, [
      { name: `${APP}Logo@3x.png`, data: colour([255, 0, 0, 255]) },
      { name: `${APP}Logo~ipad.png`, data: toCgbi(makePng(152, () => [0, 255, 0, 255])) },
      { name: `${APP}AppIcon76.png`, data: makePng(76, () => [0, 0, 255, 255]) },
      { name: `${APP}LogoLarge.png`, data: makePng(300, () => [5, 5, 5, 255]) },
    ]),
  );
  assert.deepEqual((await centre(found.icon)).rgba, [0, 255, 0, 255]);
});

test('large iTunesArtwork wins, small artwork does not', async (t) => {
  const icon = { name: `${APP}AppIcon.png`, data: makePng(180, () => [255, 0, 0, 255]) };
  const withArtwork = (size) =>
    read(
      t,
      ipa(base, [icon, { name: 'iTunesArtwork', data: makePng(size, () => [0, 0, 255, 255]) }]),
    );
  assert.deepEqual((await centre((await withArtwork(512)).icon)).rgba, [0, 0, 255, 255]);
  assert.deepEqual((await centre((await withArtwork(256)).icon)).rgba, [255, 0, 0, 255]);
});

test('no usable icon gives null', async (t) => {
  const found = await read(
    t,
    ipa({ ...base, CFBundleIconFiles: ['Icon'] }, [
      { name: `${APP}Assets.car`, data: Buffer.from('compiled') },
      { name: `${APP}Icon.png`, data: Buffer.from('not an image') },
    ]),
  );
  assert.equal(found.icon, null);
});

test('reads ZIP64 archives', async (t) => {
  const found = await read(t, ipa(base, [], { zip64: true }));
  assert.equal(found.bundle, 'com.example.a');
});

test('rejects broken files with a sentence for the user', async (t) => {
  const good = ipa(base);
  const corrupt = Buffer.from(good);
  corrupt.fill(0xff, 50, 70);
  const oversize = ipa(base, []);
  oversize.writeUInt32LE(0x7fffffff, oversize.indexOf('504b0102', 0, 'hex') + 24);
  const many = Buffer.from(ipa(base, [], { zip64: true }));
  many.writeBigUInt64LE(10_000_000n, many.indexOf('504b0606', 0, 'hex') + 32);
  const cases = [
    [Buffer.from('<html>no</html>'), /not an IPA/],
    [good.subarray(0, good.length - 30), /not an IPA|damaged/],
    [corrupt, /damaged/],
    [oversize, /too large/],
    [many, /too many files/],
    [buildZip([{ name: 'readme.txt', data: Buffer.from('x') }]), /no app inside/],
    [buildZip([{ name: `${APP}Info.plist`, data: Buffer.from('bplist00junk') }]), /cannot be read/],
    [ipa({ ...base, CFBundleIdentifier: '$(ID)' }), /bundle identifier/],
    [ipa({ ...base, CFBundleShortVersionString: '', CFBundleVersion: '' }), /version number/],
    [ipa({ CFBundleIdentifier: 'com.a', CFBundleVersion: '1' }), /no name/],
  ];
  for (const [data, message] of cases) await assert.rejects(read(t, data), { message });
});

test('a sample with padding has a realistic size', () => {
  assert.ok(buildIpa({ padding: 200_000 }).length > 200_000);
});

test('a property list built to stall the server is read quickly', () => {
  const open = '<!DOCTYPE plist PUBLIC';
  const started = Date.now();
  assert.equal(readPlist(Buffer.from(open.repeat(20_000))), null);
  assert.ok(Date.now() - started < 2000, `took ${Date.now() - started} ms`);
});

test('a binary property list cannot copy one long value again and again', () => {
  const number = (value) => {
    const bytes = Buffer.alloc(4);
    bytes.writeUInt32BE(value);
    return bytes;
  };
  // A dictionary whose value is an array that points 3000 times at one 100 KB string.
  const objects = [
    Buffer.from([0xd1, 1, 2]),
    Buffer.from([0x51, 0x61]),
    Buffer.concat([Buffer.from([0xaf, 0x12]), number(3000), Buffer.alloc(3000, 3)]),
    Buffer.concat([Buffer.from([0x5f, 0x12]), number(100_000), Buffer.alloc(100_000, 97)]),
  ];
  let position = 8;
  const offsets = objects.map((object) => {
    const at = position;
    position += object.length;
    return number(at);
  });
  const trailer = Buffer.alloc(32);
  trailer[6] = 4;
  trailer[7] = 1;
  trailer.writeUInt32BE(objects.length, 12);
  trailer.writeUInt32BE(position, 28);
  const data = Buffer.concat([Buffer.from('bplist00'), ...objects, ...offsets, trailer]);
  assert.equal(readPlist(data), null);
});

// A valid PNG made heavy with a chunk that image readers ignore.
const heavy = (side, rgba, bytes) => {
  const png = makePng(side, () => rgba);
  const filler = pngChunk('teXt', Buffer.alloc(bytes));
  return Buffer.concat([png.subarray(0, -12), filler, png.subarray(-12)]);
};
const icons = (...pictures) =>
  ipa(
    { ...base, CFBundleDisplayName: 'A' },
    pictures.map((data, index) => ({ name: `${APP}AppIcon${index}.png`, data })),
  );

test('icon pictures that are too large, alone or together, are skipped', async (t) => {
  const green = colour([0, 255, 0, 255]);
  const alone = await read(t, icons(heavy(64, [255, 0, 0, 255], 5 * 1024 ** 2), green));
  assert.deepEqual((await centre(alone.icon)).rgba, [0, 255, 0, 255]);

  const filler = heavy(32, [0, 255, 0, 255], 3.9 * 1024 ** 2);
  const last = heavy(64, [255, 0, 0, 255], 1024 ** 2);
  const together = await read(t, icons(filler, filler, filler, last));
  assert.deepEqual((await centre(together.icon)).rgba, [0, 255, 0, 255]);
});
