// Two download links for trying "add an app from a link", served slowly enough to watch.
import { createServer } from 'node:http';
import { setTimeout as sleep } from 'node:timers/promises';
import { buildIpa, makePng } from '../../tests/helpers/sample-ipa.mjs';
import { icon } from './seed.mjs';

const STEPS = 40;
const DURATION_MS = 10000;

export async function startDemoLinks() {
  // A white parcel on violet, for an app that is not in the library yet.
  const depot = makePng(256, (x, y) =>
    x > 64 && x < 192 && y > 80 && y < 190 && Math.abs(x - 128) > 6
      ? [250, 248, 255, 255]
      : [120 - (y >> 3), 70, 220 - (y >> 2), 255],
  );
  const files = {
    '/Depot-1.0.ipa': buildIpa({
      name: 'Depot',
      bundle: 'com.example.depot',
      version: '1.0',
      build: '1',
      icon: depot,
      padding: 6_000_000,
    }),
    '/FieldNotes-2.5.ipa': buildIpa({
      name: 'Field Notes',
      bundle: 'com.example.fieldnotes',
      version: '2.5',
      build: '251',
      icon: icon('notes'),
      padding: 4_000_000,
    }),
  };
  const server = createServer(async (req, res) => {
    const file = files[req.url.split('?')[0]];
    if (!file) return res.writeHead(404).end();
    res.writeHead(200, {
      'Content-Type': 'application/octet-stream',
      'Content-Length': file.length,
    });
    const step = Math.ceil(file.length / STEPS);
    for (let at = 0; at < file.length && !res.destroyed; at += step) {
      res.write(file.subarray(at, at + step));
      await sleep(DURATION_MS / STEPS);
    }
    res.end();
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  const base = `http://127.0.0.1:${server.address().port}`;
  const [fresh, update] = Object.keys(files).map((name) => base + name);
  return {
    urls: { fresh, update },
    close() {
      server.closeAllConnections();
      server.close();
    },
  };
}
