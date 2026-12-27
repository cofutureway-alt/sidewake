import { useEffect, useSyncExternalStore } from 'react';
import { api, ApiError, messageOf } from './api';
import type { App, Device, Import, Installation, Job, State, User } from './types';

type Session = { user: User | null; setup_required: boolean; setup_token_required: boolean };
type Toast = { id: number; text: string; tone: 'plain' | 'attention' };

type Snapshot = {
  session: Session | null;
  state: State | null;
  imports: Import[];
  phoneId: string | null;
  light: string | null;
  toasts: Toast[];
  error: string | null;
};

const PHONE = 'sidewake.phone';
const remembered = () => {
  try {
    return localStorage.getItem(PHONE);
  } catch {
    return null;
  }
};

let snapshot: Snapshot = {
  session: null,
  state: null,
  imports: [],
  phoneId: remembered(),
  light: null,
  toasts: [],
  error: null,
};
const listeners = new Set<() => void>();

function set(change: Partial<Snapshot>) {
  snapshot = { ...snapshot, ...change };
  listeners.forEach((listener) => listener());
}

export function useStore<T>(select: (value: Snapshot) => T): T {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => select(snapshot),
  );
}

/* Session */

export async function loadSession() {
  try {
    const session = await api<Session>('GET', '/session');
    set({ session, error: null });
    if (session.user) await refresh();
  } catch (error) {
    set({ error: messageOf(error) });
  }
}

export async function enter(user: User) {
  set({ session: { user, setup_required: false, setup_token_required: false } });
  await refresh();
}

export async function leave() {
  await api('POST', '/logout').catch(() => null);
  expire();
}

function expire() {
  set({
    session: { user: null, setup_required: false, setup_token_required: false },
    state: null,
    imports: [],
    light: null,
  });
}

/* Data */

let loading: Promise<void> | null = null;

export function refresh() {
  loading ??= api<State>('GET', '/state')
    .then((state) => set({ state, error: null }))
    .catch((error) => {
      if (error instanceof ApiError && error.status === 401) return expire();
      set({ error: messageOf(error) });
    })
    .finally(() => {
      loading = null;
    });
  return loading;
}

export const isActive = (job: Job) => job.status === 'waiting' || job.status === 'running';
const receiving = (item: Import) => item.phase === 'receiving' || item.phase === 'reading';

export function putJob(job: Job) {
  const { state } = snapshot;
  if (!state) return;
  const known = state.jobs.some((item) => item.id === job.id);
  set({
    state: {
      ...state,
      jobs: known
        ? state.jobs.map((item) => (item.id === job.id ? job : item))
        : [job, ...state.jobs],
    },
  });
}

export function putImport(item: Import) {
  const known = snapshot.imports.some((other) => other.id === item.id);
  set({
    imports: known
      ? snapshot.imports.map((other) => (other.id === item.id ? item : other))
      : [item, ...snapshot.imports],
  });
}

export function dropImport(id: string) {
  set({ imports: snapshot.imports.filter((item) => item.id !== id) });
}

export async function loadImports() {
  set({ imports: (await api<{ imports: Import[] }>('GET', '/admin/imports')).imports });
}

async function follow() {
  const before = snapshot.state;
  if (!before) return;
  const result = await api<{ jobs: Job[]; imports?: Import[] }>('GET', '/progress');
  const running = new Set(before.jobs.filter(isActive).map((job) => job.id));
  result.jobs.forEach(putJob);
  const finished = result.jobs.some((job) => running.has(job.id) && !isActive(job));
  const seen = new Set((result.imports ?? []).map((item) => item.id));
  const published = snapshot.imports.some(
    (item) => receiving(item) && item.auto_publish && !seen.has(item.id),
  );
  result.imports?.forEach(putImport);
  if (published) await loadImports();
  if (finished || published) await refresh();
}

/* Asks every second while something moves, every few seconds while a request
   waits for a phone, and rarely otherwise. */
export function useLiveData() {
  const signedIn = useStore((value) => !!value.state);
  useEffect(() => {
    if (!signedIn) return;
    let timer = 0;
    let stopped = false;
    let busy = false;
    let sinceRefresh = 0;
    const loop = async () => {
      if (busy) return;
      busy = true;
      const { state, imports } = snapshot;
      const moving =
        state?.jobs.some((job) => job.status === 'running' || job.waiting_for === 'queue') ||
        imports.some(receiving);
      const waiting = state?.jobs.some(isActive);
      const gap = document.hidden ? 15_000 : moving ? 1000 : waiting ? 3000 : 5000;
      try {
        if (moving || waiting) await follow();
        if ((sinceRefresh += gap) >= 20_000 && !document.hidden) {
          sinceRefresh = 0;
          await refresh();
        }
      } catch {
        /* The next round asks again. */
      }
      busy = false;
      if (!stopped) timer = window.setTimeout(loop, gap);
    };
    timer = window.setTimeout(loop, 600);
    const wake = () => {
      if (document.hidden) return;
      clearTimeout(timer);
      sinceRefresh = 0;
      void refresh().then(loop);
    };
    document.addEventListener('visibilitychange', wake);
    return () => {
      stopped = true;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', wake);
    };
  }, [signedIn]);
}

export function useAppState() {
  return useStore((value) => value.state)!;
}

/* The phone that Home and Apps talk about. */

export function selectPhone(id: string) {
  try {
    localStorage.setItem(PHONE, id);
  } catch {
    /* Private windows may refuse storage; the choice then lasts until reload. */
  }
  set({ phoneId: id });
}

export function usePhone(): Device | null {
  const devices = useAppState().devices;
  const id = useStore((value) => value.phoneId);
  return devices.find((device) => device.id === id) ?? devices[0] ?? null;
}

/* The room takes its light from one app at a time. */

export function useLight(icon: string | null | undefined) {
  useEffect(() => {
    if (icon !== undefined && snapshot.light !== icon) set({ light: icon });
  }, [icon]);
}

/* Short messages at the bottom of the screen. */

let toastId = 0;

export function toast(text: string, tone: Toast['tone'] = 'plain') {
  const id = ++toastId;
  set({
    toasts: [...snapshot.toasts.filter((item) => item.text !== text), { id, text, tone }].slice(-3),
  });
  setTimeout(() => dismiss(id), tone === 'plain' ? 4200 : 7000);
}

export function dismiss(id: number) {
  set({ toasts: snapshot.toasts.filter((item) => item.id !== id) });
}

export async function attempt<T>(work: () => Promise<T>): Promise<T | null> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) expire();
    toast(messageOf(error), 'attention');
    return null;
  }
}

/* Actions on one app on one phone. */

export async function install(
  app: App,
  phone: Device,
  versionId?: string,
  withoutExtensions = false,
) {
  const result = await attempt(() =>
    api<{ job: Job }>('POST', '/jobs', {
      kind: 'install',
      device_id: phone.id,
      app_id: app.id,
      ...(versionId ? { version_id: versionId } : {}),
      ...(withoutExtensions ? { without_extensions: true } : {}),
    }),
  );
  if (result) putJob(result.job);
}

export async function renew(appId: string, phone: Device) {
  const result = await attempt(() =>
    api<{ job: Job }>('POST', '/jobs', { kind: 'renew', device_id: phone.id, app_id: appId }),
  );
  if (result) putJob(result.job);
}

export async function cancelJob(job: Job) {
  if (await attempt(() => api('POST', `/jobs/${job.id}/cancel`))) await refresh();
}

export async function retryJob(job: Job, reviewed = false) {
  if (await attempt(() => api('POST', `/jobs/${job.id}/retry`, reviewed ? { reviewed } : {})))
    await refresh();
}

export async function setAutoRenew(item: Installation, value: boolean) {
  const path = `/installations/${item.device_id}/${item.app_id}`;
  if (await attempt(() => api('PATCH', path, { auto_renew: value }))) await refresh();
}
