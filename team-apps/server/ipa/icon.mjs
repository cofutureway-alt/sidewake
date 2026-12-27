import sharp from 'sharp';
import { decodeCgbi, isCgbi } from './cgbi.mjs';
import { PNG_SIGNATURE } from './png.mjs';

// A real 1024 px icon is well under these. Bigger pictures are skipped.
const MAX_ICON_BYTES = 4 * 1024 ** 2;
const MAX_HELD_BYTES = 12 * 1024 ** 2;
const MAX_CANDIDATES = 60;
const MAX_PIXELS = 4096 * 4096;

const list = (value) => (Array.isArray(value) ? value : value ? [value] : []);

function declaredNames(info) {
  return [
    info.CFBundleIcons?.CFBundlePrimaryIcon?.CFBundleIconFiles,
    info['CFBundleIcons~ipad']?.CFBundlePrimaryIcon?.CFBundleIconFiles,
    info.CFBundleIconFiles,
    info.CFBundleIconFile,
  ]
    .flatMap(list)
    .filter((name) => typeof name === 'string' && name)
    .map((name) => name.replace(/\.png$/i, ''));
}

function candidateFiles(entries, appRoot, info) {
  const names = declaredNames(info);
  const suffix = /^(@2x|@3x)?(~ipad|~iphone)?(\.png)?$/i;
  const found = [];
  for (const path of entries.keys()) {
    if (!path.startsWith(appRoot)) continue;
    const file = path.slice(appRoot.length);
    if (!file || file.includes('/')) continue;
    const declared = names.some(
      (name) => file.startsWith(name) && suffix.test(file.slice(name.length)),
    );
    if (declared || /^AppIcon.*\.png$/i.test(file)) found.push(path);
  }
  return found.slice(0, MAX_CANDIDATES);
}

// Real pixel size from the image itself; file names cannot be trusted.
async function measure(data) {
  if (data.subarray(0, 8).equals(PNG_SIGNATURE)) {
    const header = data.indexOf('IHDR', 8, 'latin1');
    if (header < 0 || header + 12 > data.length) return null;
    return { width: data.readUInt32BE(header + 4), height: data.readUInt32BE(header + 8) };
  }
  try {
    const { width, height, format } = await sharp(data).metadata();
    return ['jpeg', 'png'].includes(format) ? { width, height } : null;
  } catch {
    return null;
  }
}

async function render(data) {
  const source = isCgbi(data) ? await decodeCgbi(data) : data;
  if (!source) return null;
  try {
    return await sharp(source, { limitInputPixels: MAX_PIXELS })
      .resize(512, 512, { fit: 'cover' })
      .png()
      .toBuffer();
  } catch {
    return null;
  }
}

async function load(zip, path) {
  try {
    const data = await zip.read(path, MAX_ICON_BYTES);
    const size = data && (await measure(data));
    return size ? { data, ...size } : null;
  } catch {
    // A broken icon must not stop the import.
    return null;
  }
}

export async function pickIcon(zip, appRoot, info) {
  const artwork = await load(zip, 'iTunesArtwork');
  if (artwork && Math.min(artwork.width, artwork.height) >= 512) {
    const rendered = await render(artwork.data);
    if (rendered) return rendered;
  }
  const images = [];
  let held = 0;
  for (const path of candidateFiles(zip.entries, appRoot, info)) {
    if (held + zip.entries.get(path).size > MAX_HELD_BYTES) continue;
    const image = await load(zip, path);
    if (!image) continue;
    held += image.data.length;
    images.push(image);
  }
  images.sort((a, b) => b.width * b.height - a.width * a.height);
  for (const image of images) {
    const rendered = await render(image.data);
    if (rendered) return rendered;
  }
  return null;
}
