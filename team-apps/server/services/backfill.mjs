/* Versions carried over from the first release only have a count of extensions. Read the rest
   from their files once the server is running. */
import { existsSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { readIpa } from '../ipa/read-ipa.mjs';

export async function backfillVersions({ db, paths }) {
  const rows = db
    .prepare(
      "SELECT * FROM app_versions WHERE source='legacy' AND build IS NULL AND file IS NOT NULL",
    )
    .all();
  for (const row of rows) {
    if (!existsSync(row.file)) continue;
    try {
      const found = await readIpa(row.file);
      let icon = row.icon_file;
      if (!icon && found.icon) {
        icon = join(paths.icons, `${randomUUID()}.png`);
        await writeFile(icon, found.icon, { mode: 0o600 });
      }
      // The app may have been removed while the file was being read.
      db.prepare(
        'UPDATE app_versions SET build=?,extensions=?,icon_file=? WHERE id=? AND file IS NOT NULL',
      ).run(found.build, JSON.stringify(found.extensions), icon, row.id);
      db.prepare(
        `UPDATE apps SET icon_file=?,updated_at=? WHERE latest_version_id=? AND icon_file IS NULL
          AND custom_icon=0 AND removed_at IS NULL`,
      ).run(icon, new Date().toISOString(), row.id);
    } catch {
      /* an unreadable old file keeps what the portal already knows */
    }
  }
}
