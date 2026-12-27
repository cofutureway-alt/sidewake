// Builds small but real IPA files for tests. No file of a real app is involved.
import { randomBytes } from 'node:crypto';
import { crc32, deflateRawSync, deflateSync, inflateSync } from 'node:zlib';
import { PNG_SIGNATURE, pngChunk, pngChunks, unfilter } from '../../server/ipa/png.mjs';

const header = (width, height, colorType) => {
  const data = Buffer.alloc(13);
  data.writeUInt32BE(width, 0);
  data.writeUInt32BE(height, 4);
  data[8] = 8;
  data[9] = colorType;
  return data;
};

const scanlines = (pixels, width, channels) => {
  const rows = [];
  for (let at = 0; at < pixels.length; at += width * channels)
    rows.push(Buffer.from([0]), pixels.subarray(at, at + width * channels));
  return Buffer.concat(rows);
};

/** A square-or-not RGBA PNG; `pixel(x, y)` returns [r, g, b, a]. */
export function makePng(width, pixel = () => [30, 120, 200, 255], height = width) {
  const pixels = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y += 1)
    for (let x = 0; x < width; x += 1) pixels.set(pixel(x, y), (y * width + x) * 4);
  return Buffer.concat([
    PNG_SIGNATURE,
    pngChunk('IHDR', header(width, height, 6)),
    pngChunk('IDAT', deflateSync(scanlines(pixels, width, 4))),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

/** Re-encodes an 8-bit RGB or RGBA PNG the way Xcode does (CgBI, BGRA, premultiplied). */
export function toCgbi(png) {
  const chunks = pngChunks(png);
  const ihdr = chunks.find((chunk) => chunk.type === 'IHDR').data;
  const width = ihdr.readUInt32BE(0);
  const height = ihdr.readUInt32BE(4);
  const channels = ihdr[9] === 6 ? 4 : 3;
  const data = Buffer.concat(chunks.filter((c) => c.type === 'IDAT').map((c) => c.data));
  const pixels = unfilter(inflateSync(data), width, height, channels);
  for (let at = 0; at < pixels.length; at += channels) {
    const alpha = channels === 4 ? pixels[at + 3] : 255;
    const [r, g, b] = [0, 1, 2].map((c) => Math.round((pixels[at + c] * alpha) / 255));
    pixels.set([b, g, r], at);
  }
  return Buffer.concat([
    PNG_SIGNATURE,
    pngChunk('CgBI', Buffer.from([0x50, 0, 0x20, 0x06])),
    pngChunk('IHDR', header(width, height, channels === 4 ? 6 : 2)),
    pngChunk('IDAT', deflateRawSync(scanlines(pixels, width, channels))),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

const escapeXml = (value) =>
  value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

function xmlValue(value) {
  if (Array.isArray(value)) return `<array>${value.map(xmlValue).join('')}</array>`;
  if (typeof value === 'boolean') return value ? '<true/>' : '<false/>';
  if (typeof value === 'number') return `<integer>${value}</integer>`;
  if (typeof value === 'string') return `<string>${escapeXml(value)}</string>`;
  const pairs = Object.entries(value)
    .map(([key, item]) => `<key>${escapeXml(key)}</key>${xmlValue(item)}`)
    .join('');
  return `<dict>${pairs}</dict>`;
}

export const xmlPlist = (value) =>
  Buffer.from(
    '<?xml version="1.0" encoding="UTF-8"?>\n' +
      '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" ' +
      '"http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n' +
      `<plist version="1.0">${xmlValue(value)}</plist>`,
  );

/** Minimal bplist00 writer: dictionaries, arrays, strings, integers and booleans. */
export function binaryPlistOf(root) {
  const objects = [];
  const sized = (type, length) =>
    length < 15
      ? Buffer.from([type | length])
      : Buffer.from([type | 15, 0x11, length >> 8, length & 255]);
  const add = (value) => {
    const index = objects.push(null) - 1;
    if (typeof value === 'boolean') objects[index] = Buffer.from([value ? 9 : 8]);
    else if (typeof value === 'number') {
      const data = Buffer.from([0x12, 0, 0, 0, 0]);
      data.writeUInt32BE(value, 1);
      objects[index] = data;
    } else if (typeof value === 'string') {
      // eslint-disable-next-line no-control-regex
      const ascii = /^[\x00-\x7f]*$/.test(value);
      const bytes = ascii ? Buffer.from(value) : Buffer.from(value, 'utf16le').swap16();
      objects[index] = Buffer.concat([sized(ascii ? 0x50 : 0x60, value.length), bytes]);
    } else {
      const isArray = Array.isArray(value);
      const items = isArray ? value : [...Object.keys(value), ...Object.values(value)];
      const refs = items.map(add);
      const data = Buffer.alloc(refs.length * 2);
      refs.forEach((ref, i) => data.writeUInt16BE(ref, i * 2));
      const length = isArray ? refs.length : refs.length / 2;
      objects[index] = Buffer.concat([sized(isArray ? 0xa0 : 0xd0, length), data]);
    }
    return index;
  };
  add(root);
  const offsets = [];
  let position = 8;
  for (const object of objects) {
    offsets.push(position);
    position += object.length;
  }
  const table = Buffer.alloc(offsets.length * 4);
  offsets.forEach((offset, i) => table.writeUInt32BE(offset, i * 4));
  const trailer = Buffer.alloc(32);
  trailer[6] = 4;
  trailer[7] = 2;
  trailer.writeUInt32BE(objects.length, 12);
  trailer.writeUInt32BE(position, 28);
  return Buffer.concat([Buffer.from('bplist00'), ...objects, table, trailer]);
}

const u64 = (value) => {
  const data = Buffer.alloc(8);
  data.writeBigUInt64LE(BigInt(value));
  return data;
};

/** entries: [{ name, data, store? }]. `zip64` forces every size and offset into ZIP64 records. */
export function buildZip(entries, { zip64 = false } = {}) {
  const locals = [];
  const central = [];
  let offset = 0;
  for (const { name, data, store = false } of entries) {
    const fileName = Buffer.from(name);
    const body = store ? data : deflateRawSync(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x800, 6);
    local.writeUInt16LE(store ? 0 : 8, 8);
    local.writeUInt32LE(crc32(data), 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(fileName.length, 26);

    const extra = zip64
      ? Buffer.concat([Buffer.from([1, 0, 24, 0]), u64(data.length), u64(body.length), u64(offset)])
      : Buffer.alloc(0);
    const record = Buffer.alloc(46);
    record.writeUInt32LE(0x02014b50, 0);
    record.writeUInt16LE(45, 4);
    record.writeUInt16LE(45, 6);
    local.copy(record, 8, 6, 14);
    record.writeUInt32LE(crc32(data), 16);
    record.writeUInt32LE(zip64 ? 0xffffffff : body.length, 20);
    record.writeUInt32LE(zip64 ? 0xffffffff : data.length, 24);
    record.writeUInt16LE(fileName.length, 28);
    record.writeUInt16LE(extra.length, 30);
    record.writeUInt32LE(zip64 ? 0xffffffff : offset, 42);

    locals.push(local, fileName, body);
    central.push(record, fileName, extra);
    offset += local.length + fileName.length + body.length;
  }
  const directory = Buffer.concat(central);
  const tail = [];
  if (zip64) {
    const record = Buffer.alloc(56);
    record.writeUInt32LE(0x06064b50, 0);
    record.set(u64(44), 4);
    record.set(u64(entries.length), 24);
    record.set(u64(entries.length), 32);
    record.set(u64(directory.length), 40);
    record.set(u64(offset), 48);
    const locator = Buffer.alloc(20);
    locator.writeUInt32LE(0x07064b50, 0);
    locator.set(u64(offset + directory.length), 8);
    locator.writeUInt32LE(1, 16);
    tail.push(record, locator);
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(zip64 ? 0xffff : entries.length, 8);
  end.writeUInt16LE(zip64 ? 0xffff : entries.length, 10);
  end.writeUInt32LE(zip64 ? 0xffffffff : directory.length, 12);
  end.writeUInt32LE(zip64 ? 0xffffffff : offset, 16);
  return Buffer.concat([...locals, directory, ...tail, end]);
}

export function buildIpa({
  name = 'Sample',
  bundle = 'com.example.sample',
  version = '1.0',
  build = '1',
  minIos = '16.0',
  extensions = [],
  icon = null,
  crushed = false,
  padding = 0,
  binaryPlist = false,
} = {}) {
  const encode = binaryPlist ? binaryPlistOf : xmlPlist;
  const root = 'Payload/Sample.app/';
  const info = {
    CFBundleIdentifier: bundle,
    CFBundleExecutable: 'Sample',
    CFBundleDisplayName: name,
    CFBundleShortVersionString: version,
    CFBundleVersion: build,
    MinimumOSVersion: minIos,
  };
  if (icon) info.CFBundleIcons = { CFBundlePrimaryIcon: { CFBundleIconFiles: ['AppIcon60x60'] } };
  const entries = [{ name: `${root}Info.plist`, data: encode(info) }];
  for (const [index, extension] of extensions.entries())
    entries.push({
      name: `${root}PlugIns/Extension${index}.appex/Info.plist`,
      data: encode({ CFBundleDisplayName: extension }),
    });
  if (icon)
    entries.push({ name: `${root}AppIcon60x60@2x.png`, data: crushed ? toCgbi(icon) : icon });
  if (padding)
    entries.push({ name: `${root}padding.bin`, data: randomBytes(padding), store: true });
  return buildZip(entries);
}
