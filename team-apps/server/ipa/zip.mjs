// A central-directory zip reader over a file handle, so a 1 GiB IPA never sits in memory.
import { open } from 'node:fs/promises';
import { crc32, inflateRawSync } from 'node:zlib';

const MAX_ENTRIES = 200_000;
const MAX_DIRECTORY = 64 * 1024 ** 2;
const MAX_ENTRY = 16 * 1024 ** 2;

const EOCD = 0x06054b50;
const ZIP64_LOCATOR = 0x07064b50;
const ZIP64_EOCD = 0x06064b50;
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;

const damaged = () => new Error('This IPA file is damaged or incomplete. Download it again.');

async function readAt(handle, position, length, fileSize) {
  if (position < 0 || length < 0 || position + length > fileSize) throw damaged();
  const buffer = Buffer.alloc(length);
  let done = 0;
  while (done < length) {
    const { bytesRead } = await handle.read(buffer, done, length - done, position + done);
    if (!bytesRead) throw damaged();
    done += bytesRead;
  }
  return buffer;
}

const uint64 = (buffer, offset) => {
  const value = buffer.readBigUInt64LE(offset);
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw damaged();
  return Number(value);
};

async function findDirectory(handle, fileSize) {
  const tailLength = Math.min(fileSize, 22 + 0xffff);
  const tail = await readAt(handle, fileSize - tailLength, tailLength, fileSize);
  let at = tail.length - 22;
  while (at >= 0 && tail.readUInt32LE(at) !== EOCD) at -= 1;
  if (at < 0) throw new Error('This file is not an IPA. Choose a file that ends in .ipa.');
  let count = tail.readUInt16LE(at + 10);
  let size = tail.readUInt32LE(at + 12);
  let offset = tail.readUInt32LE(at + 16);
  const eocdPosition = fileSize - tailLength + at;
  if (eocdPosition >= 20) {
    const locator = await readAt(handle, eocdPosition - 20, 20, fileSize);
    if (locator.readUInt32LE(0) === ZIP64_LOCATOR) {
      const record = await readAt(handle, uint64(locator, 8), 56, fileSize);
      if (record.readUInt32LE(0) !== ZIP64_EOCD) throw damaged();
      count = uint64(record, 32);
      size = uint64(record, 40);
      offset = uint64(record, 48);
    }
  }
  return { count, size, offset };
}

// Fields that overflow 32 bits move to extra field 0x0001, in this fixed order.
function applyZip64(entry, extra) {
  for (let at = 0; at + 4 <= extra.length;) {
    const id = extra.readUInt16LE(at);
    const length = extra.readUInt16LE(at + 2);
    if (id === 1) {
      let cursor = at + 4;
      for (const key of ['size', 'compressedSize', 'offset']) {
        if (entry[key] !== 0xffffffff) continue;
        if (cursor + 8 > extra.length) throw damaged();
        entry[key] = uint64(extra, cursor);
        cursor += 8;
      }
      return;
    }
    at += 4 + length;
  }
}

function parseDirectory(buffer, count) {
  const entries = new Map();
  let at = 0;
  for (let index = 0; index < count; index += 1) {
    if (at + 46 > buffer.length || buffer.readUInt32LE(at) !== CENTRAL) throw damaged();
    const nameLength = buffer.readUInt16LE(at + 28);
    const extraLength = buffer.readUInt16LE(at + 30);
    const commentLength = buffer.readUInt16LE(at + 32);
    const next = at + 46 + nameLength + extraLength + commentLength;
    if (next > buffer.length) throw damaged();
    const entry = {
      name: buffer.toString('utf8', at + 46, at + 46 + nameLength),
      flags: buffer.readUInt16LE(at + 8),
      method: buffer.readUInt16LE(at + 10),
      crc: buffer.readUInt32LE(at + 16),
      compressedSize: buffer.readUInt32LE(at + 20),
      size: buffer.readUInt32LE(at + 24),
      offset: buffer.readUInt32LE(at + 42),
    };
    const extraStart = at + 46 + nameLength;
    applyZip64(entry, buffer.subarray(extraStart, extraStart + extraLength));
    entries.set(entry.name, entry);
    at = next;
  }
  return entries;
}

export async function openZip(path) {
  const handle = await open(path, 'r');
  try {
    const fileSize = (await handle.stat()).size;
    const directory = await findDirectory(handle, fileSize);
    if (directory.count > MAX_ENTRIES) throw new Error('This IPA holds too many files to be read.');
    if (directory.size > MAX_DIRECTORY) throw damaged();
    const entries = parseDirectory(
      await readAt(handle, directory.offset, directory.size, fileSize),
      directory.count,
    );

    async function read(name, maxSize = MAX_ENTRY) {
      const entry = entries.get(name);
      if (!entry) return null;
      if (entry.size > maxSize || entry.compressedSize > maxSize + 1024 ** 2)
        throw new Error('A file inside this IPA is too large to be read.');
      if (entry.flags & 1) throw new Error('This IPA is password protected and cannot be read.');
      const header = await readAt(handle, entry.offset, 30, fileSize);
      if (header.readUInt32LE(0) !== LOCAL) throw damaged();
      const start = entry.offset + 30 + header.readUInt16LE(26) + header.readUInt16LE(28);
      const raw = await readAt(handle, start, entry.compressedSize, fileSize);
      let data;
      if (entry.method === 0) data = raw;
      else if (entry.method === 8) {
        try {
          data = inflateRawSync(raw, { maxOutputLength: entry.size + 1 });
        } catch {
          throw damaged();
        }
      } else throw new Error('This IPA uses a compression method that cannot be read.');
      if (data.length !== entry.size || crc32(data) !== entry.crc) throw damaged();
      return data;
    }

    return { entries, read, close: () => handle.close() };
  } catch (error) {
    await handle.close();
    throw error;
  }
}
