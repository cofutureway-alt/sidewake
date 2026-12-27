/* What listening beyond this computer means: which addresses reach the portal. */
import { createServer } from 'node:net';
import { hostname, networkInterfaces } from 'node:os';

export const isLoopback = (host) => /^(127\.|::1$|localhost$)/.test(host);
const isWildcard = (host) => host === '0.0.0.0' || host === '::';

/* The IPv4 addresses of this computer on its networks. */
export function lanAddresses(interfaces = networkInterfaces()) {
  return Object.values(interfaces)
    .flat()
    .filter((face) => face.family === 'IPv4' && !face.internal)
    .map((face) => face.address)
    .filter((address) => !address.startsWith('169.254.'));
}

/* The names a browser may use for the portal. They are listed rather than taken from the Host
   header, which a DNS rebinding page controls. Read per request: addresses change with DHCP. */
export function portalHosts(listenHost) {
  const local = ['127.0.0.1', 'localhost'];
  if (isLoopback(listenHost)) return local;
  if (!isWildcard(listenHost)) return [...local, listenHost];
  const name = hostname().toLowerCase();
  return [...local, ...lanAddresses(), name, `${name}.local`];
}

/* Resolves to the port when it can be opened on this computer, or to null when it is taken. */
export function openPort(port, host = '127.0.0.1') {
  return new Promise((accept) => {
    const probe = createServer();
    probe.once('error', () => accept(null));
    probe.listen(port, host, () => {
      const found = probe.address().port;
      probe.close(() => accept(found));
    });
  });
}
