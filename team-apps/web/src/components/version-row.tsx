import { compareVersions, megabytes, shortDate } from '../lib/format';
import { install } from '../lib/store';
import type { App, Device, Installation, Version } from '../lib/types';
import { Icon } from './icon';

export const isInstalled = (version: Version, installation: Installation | null) =>
  !!installation &&
  (installation.version_id
    ? installation.version_id === version.id
    : installation.version === version.version);

/* One version of an app, with the single action that makes sense for this phone. */
export function VersionRow({
  app,
  version,
  phone,
  installation,
  busy,
}: {
  app: App;
  version: Version;
  phone: Device | null;
  installation: Installation | null;
  busy: boolean;
}) {
  const here = isInstalled(version, installation);
  const older = installation && compareVersions(version.version, installation.version) < 0;
  return (
    <div className={`version-row ${here ? 'is-here' : ''}`}>
      <strong className="mono">{version.version}</strong>
      <span>
        <span className="version-notes">
          {version.notes || (version.is_latest ? 'Latest version' : 'No notes')}
        </span>
        <small>
          {[shortDate(version.created_at), megabytes(version.size)].filter(Boolean).join(', ')}
        </small>
      </span>
      {here ? (
        <span className="is-installed">
          <Icon name="check" />
          Installed
        </span>
      ) : (
        phone?.ready && (
          <button
            type="button"
            className="btn soft"
            disabled={busy}
            onClick={() => void install(app, phone, version.id)}
          >
            {!installation ? 'Install' : older ? 'Go back' : 'Update'}
            <span className="sr">
              {' '}
              {app.name} to {version.version}
            </span>
          </button>
        )
      )}
    </div>
  );
}
