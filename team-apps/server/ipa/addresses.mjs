// Which network addresses a download may connect to.
import { BlockList, isIP } from 'node:net';
import { lookup } from 'node:dns/promises';

const blocked4 = new BlockList();
for (const [address, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
])
  blocked4.addSubnet(address, prefix, 'ipv4');

function groupsOf(address) {
  // The URL parser rewrites any IPv6 spelling, dotted tails included, into plain hex groups.
  const plain = new URL(`http://[${address}]`).hostname.slice(1, -1);
  const [head, tail] = plain.split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const zeros = tail === undefined ? 0 : 8 - left.length - right.length;
  return [...left, ...Array(zeros).fill('0'), ...right].map((group) => parseInt(group, 16));
}

const embedded4 = (high, low) => `${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`;

export function isPublicAddress(address) {
  const plain = String(address).split('%')[0];
  const family = isIP(plain);
  if (family === 4) return !blocked4.check(plain, 'ipv4');
  if (family !== 6) return false;
  const g = groupsOf(plain);
  const zero = (from, to) => g.slice(from, to).every((value) => value === 0);
  const mapped = zero(0, 5) && g[5] === 0xffff;
  const nat64 = g[0] === 0x64 && g[1] === 0xff9b && zero(2, 6);
  if (mapped || nat64) return isPublicAddress(embedded4(g[6], g[7]));
  // Only global unicast (2000::/3) is public; this excludes ::, ::1, fc00::/7, fe80::/10, ff00::/8.
  if (g[0] >> 13 !== 1) return false;
  if (g[0] === 0x2002) return isPublicAddress(embedded4(g[1], g[2]));
  if (g[0] === 0x2001 && (g[1] < 0x200 || g[1] === 0xdb8)) return false;
  if (g[0] === 0x3fff && g[1] < 0x1000) return false;
  return true;
}

const resolveAll = (host) => lookup(host, { all: true, verbatim: true });

const REFUSED =
  'That link points to a private or local network address, which is not allowed. ' +
  'Use a public download link.';

// All addresses of a host, each of them checked. The connection is then pinned to this list.
export async function checkedAddresses(hostname, options) {
  const { allowPrivate, resolve = resolveAll, isPublic = isPublicAddress } = options;
  const host = hostname.replace(/^\[|\]$/g, '');
  const family = isIP(host);
  let addresses;
  if (family) addresses = [{ address: host, family }];
  else {
    try {
      addresses = await resolve(host);
    } catch {
      addresses = [];
    }
  }
  if (!addresses.length)
    throw new Error(`The server ${host} could not be found. Check the link and try again.`);
  if (!allowPrivate && addresses.some((entry) => !isPublic(entry.address)))
    throw new Error(REFUSED);
  return addresses;
}
