import { openZip } from './zip.mjs';
import { readPlist } from './plist.mjs';
import { pickIcon } from './icon.mjs';

const MAX_PLIST = 2 * 1024 ** 2;

const CATEGORIES = {
  productivity: 'Productivity',
  business: 'Productivity',
  'social networking': 'Communication',
  communication: 'Communication',
  utilities: 'Tools',
  'developer tools': 'Tools',
};

// A text value, or '' when it is missing or an unresolved build variable like $(PRODUCT_NAME).
function text(value) {
  if (typeof value !== 'string' && typeof value !== 'number') return '';
  const result = String(value).trim();
  return /\$[({]/.test(result) ? '' : result;
}

const clip = (value, length) => value.slice(0, length);

async function plistAt(zip, path) {
  const data = await zip.read(path, MAX_PLIST);
  return data && readPlist(data);
}

function describe(info) {
  const bundle = text(info.CFBundleIdentifier);
  if (!/^[A-Za-z0-9._-]{1,255}$/.test(bundle))
    throw new Error('This app has no valid bundle identifier, so it cannot be added.');
  const name =
    text(info.CFBundleDisplayName) || text(info.CFBundleName) || text(info.CFBundleExecutable);
  if (!name) throw new Error('This app has no name in its Info.plist, so it cannot be added.');
  const build = text(info.CFBundleVersion);
  const version = text(info.CFBundleShortVersionString) || build;
  if (!version || version.length > 40 || build.length > 40)
    throw new Error('This app has no valid version number, so it cannot be added.');
  return {
    name: clip(name, 120),
    bundle,
    version,
    build: build || null,
    minIos: clip(text(info.MinimumOSVersion), 20) || null,
  };
}

async function extensionNames(zip, appRoot) {
  const names = [];
  for (const path of zip.entries.keys()) {
    if (!path.startsWith(appRoot)) continue;
    const match = /^(?:PlugIns|Extensions)\/([^/]+)\.appex\/Info\.plist$/.exec(
      path.slice(appRoot.length),
    );
    if (!match || names.length >= 100) continue;
    let info = null;
    try {
      info = await plistAt(zip, path);
    } catch {
      // The folder name is good enough when the extension's plist is unreadable.
    }
    const name = text(info?.CFBundleDisplayName) || text(info?.CFBundleName) || match[1];
    names.push(clip(name, 120));
  }
  return names.sort();
}

async function storeDetails(zip) {
  let data = null;
  try {
    data = await plistAt(zip, 'iTunesMetadata.plist');
  } catch {
    // Store metadata is optional.
  }
  return {
    developer: clip(text(data?.artistName), 120) || null,
    category: CATEGORIES[text(data?.genre).toLowerCase()] ?? null,
  };
}

export async function readIpa(path) {
  const zip = await openZip(path);
  try {
    const infoPath = [...zip.entries.keys()].find((name) =>
      /^Payload\/[^/]+\.app\/Info\.plist$/.test(name),
    );
    if (!infoPath)
      throw new Error('This file is not an iPhone app: there is no app inside its Payload folder.');
    const info = await plistAt(zip, infoPath);
    if (!info) throw new Error('The Info.plist of this app cannot be read. Export the IPA again.');
    const appRoot = infoPath.slice(0, -'Info.plist'.length);
    return {
      ...describe(info),
      extensions: await extensionNames(zip, appRoot),
      ...(await storeDetails(zip)),
      icon: await pickIcon(zip, appRoot, info),
    };
  } finally {
    await zip.close();
  }
}
