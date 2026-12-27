import type { Import } from './types';

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string | null = null,
  ) {
    super(message);
  }
}

const offline = 'The server cannot be reached. Check your connection and try again.';

export async function api<T = { ok: true }>(
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
  path: string,
  body?: unknown,
  headers: Record<string, string> = {},
): Promise<T> {
  const raw = body instanceof FormData || body instanceof Blob;
  let response: Response;
  try {
    response = await fetch(`/api${path}`, {
      method,
      headers: {
        'X-Sidewake-Client': 'web',
        ...(body instanceof Blob ? { 'Content-Type': 'application/octet-stream' } : {}),
        ...(body !== undefined && !raw ? { 'Content-Type': 'application/json' } : {}),
        ...headers,
      },
      body: body === undefined ? undefined : raw ? (body as BodyInit) : JSON.stringify(body),
    });
  } catch {
    throw new ApiError(offline, 0);
  }
  const data = await response.json().catch(() => null);
  if (!response.ok)
    throw new ApiError(
      data?.error || (response.status >= 500 ? offline : 'That did not work. Try again.'),
      response.status,
      data?.code ?? null,
    );
  return data as T;
}

export const messageOf = (error: unknown) =>
  error instanceof Error ? error.message : 'That did not work. Try again.';

const CHUNK = 4 * 1024 * 1024;
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));

/* Sends a file in small pieces, so a proxy with a body limit or a short network
   drop does not end a large upload. */
export async function sendFile(
  item: Import,
  file: File,
  report: (item: Import) => void,
  signal: AbortSignal,
) {
  let current = item;
  let failures = 0;
  while (current.bytes < file.size && !signal.aborted) {
    const offset = current.bytes;
    try {
      const result = await api<{ import: Import }>(
        'PUT',
        `/admin/imports/${item.id}/chunks?offset=${offset}`,
        file.slice(offset, offset + CHUNK),
      );
      current = result.import;
      failures = 0;
      report(current);
    } catch (error) {
      const status = error instanceof ApiError ? error.status : 0;
      // The last piece arrived but its answer was lost, and the app was published meanwhile.
      if (status === 404 && item.auto_publish && offset + CHUNK >= file.size) return;
      if ((status >= 400 && status < 500 && status !== 409) || ++failures > 5) throw error;
      await pause(500 * 2 ** failures);
      current = (await api<{ import: Import }>('GET', `/admin/imports/${item.id}`)).import;
    }
  }
}
