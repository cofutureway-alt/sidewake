import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export function temporary(t) {
  const root = mkdtempSync(join(tmpdir(), 'sidewake-ipa-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  let counter = 0;
  return {
    root,
    path: (name = `file-${(counter += 1)}`) => join(root, name),
    file(data) {
      const path = join(root, `file-${(counter += 1)}.ipa`);
      writeFileSync(path, data);
      return path;
    },
  };
}

export async function serve(t, handler) {
  const server = createServer(handler);
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return `http://127.0.0.1:${server.address().port}`;
}
