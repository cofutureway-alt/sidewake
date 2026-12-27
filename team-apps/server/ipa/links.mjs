function driveDownload(url) {
  const fromPath = /^\/file\/d\/([\w-]+)/.exec(url.pathname)?.[1];
  const fromQuery = ['/open', '/uc'].includes(url.pathname) ? url.searchParams.get('id') : null;
  const id = fromPath || fromQuery;
  if (!id) return null;
  const direct = new URL('https://drive.usercontent.google.com/download');
  direct.search = new URLSearchParams({ id, export: 'download', confirm: 't' }).toString();
  return direct;
}

// Turns a share link into a direct download link. Throws with a sentence for the user.
export function normalizeLink(input) {
  const source = String(input ?? '').trim();
  let url;
  try {
    url = new URL(source);
  } catch {
    throw new Error('That is not a complete link. Copy the whole address, starting with https://.');
  }
  if (!['http:', 'https:'].includes(url.protocol))
    throw new Error('Only links that start with http:// or https:// can be downloaded.');
  // new URL() silently promotes the first path segment to the host in "https:///file".
  if (!url.hostname || /^https?:\/\/[/\\]/i.test(source))
    throw new Error('That link has no server name. Copy the whole address again.');
  if (url.username || url.password)
    throw new Error('Links with a user name or password in them are not accepted.');

  const host = url.hostname.toLowerCase();
  if (host === 'dropbox.com' || host === 'www.dropbox.com') {
    url.searchParams.delete('raw');
    url.searchParams.set('dl', '1');
    return url.href;
  }
  if (host === 'drive.google.com') return driveDownload(url)?.href ?? url.href;
  if (host === 'github.com' && /^\/[^/]+\/[^/]+\/blob\//.test(url.pathname)) {
    url.pathname = url.pathname.replace('/blob/', '/raw/');
    return url.href;
  }
  return url.href;
}
