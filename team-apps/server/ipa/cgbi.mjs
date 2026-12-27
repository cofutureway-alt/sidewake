// Xcode "crushes" PNGs: a CgBI chunk, raw deflate data, BGRA order and premultiplied alpha.
// Image libraries refuse them, so they are turned back into ordinary PNGs here.
import { inflateRawSync } from 'node:zlib';
import sharp from 'sharp';
import { pngChunks, unfilter } from './png.mjs';

const MAX_SIDE = 4096;

export const isCgbi = (buffer) => buffer.subarray(12, 16).toString('latin1') === 'CgBI';

function decodePixels(chunks) {
  const header = chunks.find((chunk) => chunk.type === 'IHDR')?.data;
  if (!header || header.length < 13) return null;
  const width = header.readUInt32BE(0);
  const height = header.readUInt32BE(4);
  const [depth, colorType, , , interlace] = header.subarray(8, 13);
  const channels = colorType === 6 ? 4 : colorType === 2 ? 3 : 0;
  if (depth !== 8 || !channels || interlace !== 0) return null;
  if (!width || !height || width > MAX_SIDE || height > MAX_SIDE) return null;
  const compressed = Buffer.concat(chunks.filter((c) => c.type === 'IDAT').map((c) => c.data));
  const inflated = inflateRawSync(compressed, {
    maxOutputLength: (width * channels + 1) * height,
  });
  const pixels = unfilter(inflated, width, height, channels);
  return pixels && { pixels, width, height, channels };
}

function restoreColours(pixels, channels) {
  for (let at = 0; at < pixels.length; at += channels) {
    const blue = pixels[at];
    pixels[at] = pixels[at + 2];
    pixels[at + 2] = blue;
    if (channels !== 4) continue;
    const alpha = pixels[at + 3];
    if (alpha === 0 || alpha === 255) continue;
    for (let c = 0; c < 3; c += 1)
      pixels[at + c] = Math.min(255, Math.round((pixels[at + c] * 255) / alpha));
  }
}

// Returns a normal PNG, or null when this variant is not supported.
export async function decodeCgbi(buffer) {
  try {
    const chunks = pngChunks(buffer);
    const image = chunks && decodePixels(chunks);
    if (!image) return null;
    const { pixels, width, height, channels } = image;
    restoreColours(pixels, channels);
    return await sharp(pixels, { raw: { width, height, channels } }).png().toBuffer();
  } catch {
    return null;
  }
}
