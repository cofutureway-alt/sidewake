import { useEffect, useRef, useState } from 'react';
import type { DragEvent } from 'react';
import { AppIcon } from '../components/app-icon';
import { Choice, Field, FormError, Switch, TextArea, useSubmit } from '../components/form';
import { Icon } from '../components/icon';
import { Bar } from '../components/progress';
import { useTitle } from '../components/shell';
import { api, messageOf, sendFile } from '../lib/api';
import { megabytes, plural, timeLeft, transferred } from '../lib/format';
import { navigate } from '../lib/router';
import {
  attempt,
  dropImport,
  loadImports,
  putImport,
  refresh,
  toast,
  useAppState,
  useLight,
  useStore,
} from '../lib/store';
import { categories } from '../lib/types';
import type { App, Category, Import } from '../lib/types';

// Uploads outlive the page, so moving around the portal does not stop them.
const uploads = new Map<string, AbortController>();

async function startUpload(file: File, autoPublish: boolean) {
  const { import: item } = await api<{ import: Import }>('POST', '/admin/imports', {
    file_name: file.name,
    size: file.size,
    auto_publish: autoPublish,
  });
  putImport(item);
  const control = new AbortController();
  uploads.set(item.id, control);
  void sendFile(item, file, putImport, control.signal)
    .catch((error) => !control.signal.aborted && toast(messageOf(error), 'attention'))
    .finally(() => uploads.delete(item.id));
  return item;
}

async function discard(item: Import) {
  uploads.get(item.id)?.abort();
  if (await attempt(() => api('DELETE', `/admin/imports/${item.id}`))) dropImport(item.id);
}

export function AddAppPage() {
  const state = useAppState();
  const imports = useStore((value) => value.imports);
  const [target] = useState(() => new URLSearchParams(location.search).get('app'));
  const [chosen, choose] = useState<string | null | undefined>(undefined);
  const current =
    chosen === null
      ? null
      : (imports.find((item) => item.id === chosen) ?? (chosen ? null : (imports[0] ?? null)));
  const targetApp = state.apps.find((app) => app.id === target) ?? null;
  const known = state.apps.find((app) => app.id === current?.match?.app_id);
  useTitle(targetApp ? `New version of ${targetApp.name}` : 'Add an app');
  useLight(current?.metadata?.icon_url ?? known?.icon_url ?? targetApp?.icon_url);

  useEffect(() => void attempt(loadImports), []);

  // An import that publishes itself leaves the list. Follow it to its app.
  const watched = useRef<Import | null>(null);
  useEffect(() => {
    const before = watched.current;
    watched.current = current;
    if (!before?.auto_publish || imports.some((item) => item.id === before.id)) return;
    if (before.phase !== 'receiving' && before.phase !== 'reading') return;
    void refresh().then(() => {
      const newest = [...state.apps].sort((a, b) => b.updated_at.localeCompare(a.updated_at))[0];
      if (newest) navigate(`/apps/${newest.id}`, { replace: true });
    });
  }, [imports, current, state.apps]);

  const rest = imports.filter((item) => item !== current);

  return (
    <div className="import-page">
      {current ? (
        <Current key={current.id} item={current} done={() => choose(undefined)} />
      ) : (
        <Start target={targetApp} started={(item) => choose(item.id)} />
      )}
      {(rest.length > 0 || current) && (
        <section className="dock glass" aria-label="Other files">
          {rest.map((item) => (
            <button
              key={item.id}
              type="button"
              className="dock-item"
              onClick={() => choose(item.id)}
            >
              <AppIcon
                name={item.metadata?.name ?? item.file_name}
                src={item.metadata?.icon_url ?? null}
                size="var(--dock-icon)"
              />
              <span>
                <strong>{item.metadata?.name ?? item.file_name}</strong>
                <small>{importText(item)}</small>
              </span>
            </button>
          ))}
          {current && (
            <button type="button" className="dock-item is-add" onClick={() => choose(null)}>
              <span className="dock-add">
                <Icon name="plus" />
              </span>
              <span>
                <strong>Add another</strong>
                <small>Link or file</small>
              </span>
            </button>
          )}
        </section>
      )}
    </div>
  );
}

function importText(item: Import) {
  if (item.phase === 'failed') return 'Did not work';
  if (item.phase === 'ready') return `Ready, ${item.metadata?.version}`;
  if (item.phase === 'reading') return 'Reading the file';
  return item.total
    ? `${Math.floor((item.bytes / item.total) * 100)}%`
    : (megabytes(item.bytes) as string);
}

function Start({ target, started }: { target: App | null; started: (item: Import) => void }) {
  const [auto, setAuto] = useState(false);
  const [over, setOver] = useState(false);
  const picker = useRef<HTMLInputElement>(null);
  const form = useSubmit(async (data) => {
    const url = String(data.get('url')).trim();
    const result = await api<{ import: Import }>('POST', '/admin/imports', {
      url,
      auto_publish: auto,
    });
    putImport(result.import);
    started(result.import);
  });
  async function take(file: File | undefined) {
    if (!file) return;
    if (!/\.ipa$/i.test(file.name)) return form.setError('Choose a file that ends in .ipa.');
    form.setError('');
    try {
      started(await startUpload(file, auto));
    } catch (error) {
      form.setError(messageOf(error));
    }
  }
  const drop = (event: DragEvent) => {
    event.preventDefault();
    setOver(false);
    void take(event.dataTransfer.files[0]);
  };
  return (
    <section
      className={`import-start ${over ? 'is-over' : ''}`}
      onDragOver={(event) => {
        event.preventDefault();
        setOver(true);
      }}
      onDragLeave={(event) => event.currentTarget === event.target && setOver(false)}
      onDrop={drop}
    >
      <h1>{target ? `New version of ${target.name}` : 'Add an app'}</h1>
      <p className="say">
        Paste the download link. The server fetches the file and reads the name, icon and version
        from it.
      </p>
      <form onSubmit={form.submit} className="link-form glass">
        <Icon name="link" size={24} />
        <label className="sr" htmlFor="link">
          Download link
        </label>
        <input
          id="link"
          name="url"
          type="url"
          inputMode="url"
          autoComplete="off"
          spellCheck={false}
          placeholder="https://"
          required
          autoFocus
        />
        <button className="btn main big" disabled={form.busy}>
          {form.busy ? 'Opening' : 'Get app'}
        </button>
      </form>
      <FormError text={form.error} />
      <div className="import-options">
        <button type="button" className="btn glass big" onClick={() => picker.current?.click()}>
          <Icon name="file" />
          Choose an IPA file
        </button>
        <input
          ref={picker}
          type="file"
          accept=".ipa"
          hidden
          onChange={(event) => void take(event.target.files?.[0])}
        />
        <Switch
          label="Publish by itself"
          hint="Goes to the library as soon as the file has been read."
          checked={auto}
          change={setAuto}
        />
      </div>
    </section>
  );
}

function Current({ item, done }: { item: Import; done: () => void }) {
  if (item.phase === 'ready' && item.metadata) return <Review item={item} done={done} />;
  if (item.phase === 'failed')
    return (
      <section className="import-stage">
        <div className="import-blank is-failed" aria-hidden="true" />
        <h1>That did not work</h1>
        <p className="say" role="alert">
          {item.error}
        </p>
        <div className="acts">
          <button
            type="button"
            className="btn main big"
            onClick={() => void discard(item).then(done)}
          >
            Try another link
          </button>
        </div>
      </section>
    );
  return <Receiving item={item} done={done} />;
}

function Receiving({ item, done }: { item: Import; done: () => void }) {
  const reading = item.phase === 'reading';
  const share = item.total ? Math.min(1, item.bytes / item.total) : null;
  const left =
    item.total && item.bytes_per_second ? (item.total - item.bytes) / item.bytes_per_second : null;
  return (
    <section className="import-stage">
      <div
        className="import-blank"
        style={{ filter: `blur(${22 - (reading ? 22 : (share ?? 0) * 16)}px)` }}
        aria-hidden="true"
      />
      <h1 className="num">
        {reading
          ? 'Reading'
          : share === null
            ? megabytes(item.bytes)
            : `${Math.floor(share * 100)}%`}
      </h1>
      <p className="say num" aria-live="polite">
        {reading
          ? 'Taking the name, icon and version out of the file.'
          : [
              item.bytes ? transferred(item.bytes, item.total) : 'Waiting for the first bytes',
              item.bytes_per_second ? `${megabytes(item.bytes_per_second)} per second` : null,
              timeLeft(left),
            ]
              .filter(Boolean)
              .join(', ')}
      </p>
      <Bar value={reading ? 100 : share === null ? null : share * 100} label={item.file_name} />
      <p className="aside">
        {item.file_name}.{' '}
        {item.source === 'link'
          ? 'You can leave this page. The server keeps going.'
          : 'Keep this window open until the upload ends.'}
      </p>
      <div className="acts">
        <button type="button" className="btn glass" onClick={() => void discard(item).then(done)}>
          Stop
        </button>
      </div>
    </section>
  );
}

function Review({ item, done }: { item: Import; done: () => void }) {
  const meta = item.metadata!;
  const update = item.match;
  const [name, setName] = useState(meta.name);
  const [category, setCategory] = useState<Category>(meta.category);
  const [published, setPublished] = useState(true);
  const [latest, setLatest] = useState(true);
  const form = useSubmit(async (data) => {
    const text = (key: string) => String(data.get(key) ?? '').trim();
    const result = await api<{ app: App }>('POST', `/admin/imports/${item.id}/publish`, {
      notes: text('notes'),
      published,
      ...(update
        ? { app_id: update.app_id, make_latest: latest }
        : { name, subtitle: text('subtitle'), description: text('description'), category }),
    });
    dropImport(item.id);
    await refresh();
    toast(`${result.app.name} ${meta.version} is in the library.`);
    navigate(`/apps/${result.app.id}`, { replace: true });
  });
  const facts = [
    [
      'Version',
      meta.build && meta.build !== meta.version ? `${meta.version} (${meta.build})` : meta.version,
    ],
    ['Size', megabytes(meta.size)],
    ['Needs', meta.min_ios && `iOS ${meta.min_ios} or later`],
    ['Bundle', meta.bundle],
    ['Extensions', meta.extensions.length ? plural(meta.extensions.length, 'extension') : null],
    ['Developer', meta.developer],
  ].filter(([, value]) => value);
  return (
    <form className="import-review" onSubmit={form.submit}>
      <div className="import-found">
        <AppIcon
          name={meta.name}
          src={meta.icon_url}
          size="var(--hero-icon)"
          className="is-raised is-arriving"
        />
        <h1>{update ? update.name : name || meta.name}</h1>
        <p className="say">
          {!update
            ? 'Everything below was read from the file. Change what you like, or publish it as it is.'
            : update.same_version
              ? `The library already has ${meta.version}. Publishing adds this file as a second copy of it.`
              : `This is a new version${update.latest_version ? `. The library has ${update.latest_version}` : ''}. Older versions stay available.`}
        </p>
        <dl className="facts">
          {facts.map(([key, value]) => (
            <div key={key}>
              <dt>{key}</dt>
              <dd className={key === 'Bundle' ? 'mono' : 'num'}>{value}</dd>
            </div>
          ))}
        </dl>
      </div>
      <div className="panel glass">
        {!update && (
          <>
            <Field
              label="Name"
              value={name}
              onChange={(event) => setName(event.target.value)}
              required
              maxLength={60}
            />
            <Field
              label="Short line"
              name="subtitle"
              maxLength={90}
              hint="Optional. Shown under the name."
            />
            <TextArea label="Description" name="description" maxLength={2000} />
            <Choice
              label="Category"
              value={category}
              change={setCategory}
              options={categories.map((value) => ({ value, text: value }))}
            />
          </>
        )}
        <TextArea
          label="What changed"
          name="notes"
          maxLength={600}
          hint="Optional. Shown next to the version."
        />
        <Switch label="Visible to the team" checked={published} change={setPublished} />
        {update && (
          <Switch
            label="Make it the latest version"
            hint="People with an older version are offered this one."
            checked={latest}
            change={setLatest}
          />
        )}
        <FormError text={form.error} />
        <div className="row end">
          <button type="button" className="btn quiet" onClick={() => void discard(item).then(done)}>
            Discard
          </button>
          <button className="btn main big" disabled={form.busy}>
            {form.busy ? 'Publishing' : update ? `Publish ${meta.version}` : 'Publish app'}
          </button>
        </div>
      </div>
    </form>
  );
}
