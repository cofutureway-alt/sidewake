// An HTTP client that keeps its cookie, the way the web app does.
export function createClient(base, { header = 'X-Sidewake-Client' } = {}) {
  const client = {
    cookie: '',
    async request(method, path, { body, raw, form, headers = {} } = {}) {
      const all = { ...(header ? { [header]: 'web' } : {}), ...headers };
      if (client.cookie) all.Cookie = client.cookie;
      if (body !== undefined) all['Content-Type'] = 'application/json';
      if (raw) all['Content-Type'] = 'application/octet-stream';
      const response = await fetch(`${base}/api${path}`, {
        method,
        headers: all,
        body: form ?? raw ?? (body === undefined ? undefined : JSON.stringify(body)),
      });
      const set = response.headers.getSetCookie().find((value) => /^\w+=[0-9a-f]{64}/.test(value));
      if (set) client.cookie = set.split(';')[0];
      const type = response.headers.get('content-type') ?? '';
      const data = type.includes('json')
        ? await response.json()
        : Buffer.from(await response.arrayBuffer());
      return { status: response.status, body: data, headers: response.headers };
    },
    get: (path, options) => client.request('GET', path, options),
    post: (path, body, options) => client.request('POST', path, { body, ...options }),
    put: (path, body, options) => client.request('PUT', path, { body, ...options }),
    patch: (path, body, options) => client.request('PATCH', path, { body, ...options }),
    delete: (path, options) => client.request('DELETE', path, options),
  };
  return client;
}
