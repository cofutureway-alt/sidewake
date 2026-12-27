import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { createWriteStream } from 'node:fs';
import { rename, rm } from 'node:fs/promises';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { checkedAddresses } from './addresses.mjs';
import { fileNameFrom } from './file-name.mjs';

const GIB = 1024 ** 3;
const PROGRESS_MS = 200;
const WEB_PAGE = 'That link opens a web page, not an IPA file. Use the direct download link.';
const CUT_OFF = 'The download stopped before the whole file arrived. Try again.';
const TOO_LARGE = 'That file is larger than 1 GB, which is more than the library accepts.';

class DownloadError extends Error {}
const fail = (message) => new DownloadError(message);

function statusError(status) {
  if (status === 401 || status === 403)
    return fail(
      `The server refused access to this file (${status}). The link may need a sign-in or may ` +
        'have expired. Create a new public download link.',
    );
  if (status === 404 || status === 410)
    return fail(`There is no file at that link (${status}). Check the link or create a new one.`);
  if (status === 429)
    return fail('The server says there were too many downloads. Wait a while and try again.');
  if (status >= 500)
    return fail(`The server that holds the file has a problem (${status}). Try again later.`);
  return fail(`The server answered in an unexpected way (${status}). Use a direct download link.`);
}

// Sends one GET and resolves with the response headers.
async function send(url, { signal, ...rules }) {
  const aborted = new Promise((_, reject) => {
    if (signal.aborted) reject(signal.reason);
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  });
  const addresses = await Promise.race([checkedAddresses(url.hostname, rules), aborted]);
  const pinned = (hostname, options, callback) =>
    options.all
      ? callback(null, addresses)
      : callback(null, addresses[0].address, addresses[0].family);
  const request = url.protocol === 'https:' ? httpsRequest : httpRequest;
  return new Promise((done, reject) => {
    const outgoing = request(url, {
      agent: false,
      lookup: pinned,
      signal,
      headers: { 'User-Agent': 'Sidewake', 'Accept-Encoding': 'identity', Accept: '*/*' },
    });
    outgoing.on('response', done);
    outgoing.on('error', reject);
    outgoing.end();
  });
}

async function follow(start, options) {
  let url = new URL(start);
  for (let hop = 0; ; hop += 1) {
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password)
      throw fail('That link redirects to an address that cannot be downloaded.');
    const response = await send(url, options);
    const status = response.statusCode;
    if (![301, 302, 303, 307, 308].includes(status)) return { response, url };
    response.destroy();
    const location = response.headers.location;
    if (!location) throw statusError(status);
    if (hop >= options.maxRedirects)
      throw fail('That link redirects too many times. Use the direct download link.');
    url = new URL(location, url);
  }
}

function checkResponse(response, maxBytes) {
  const { statusCode, headers } = response;
  if (statusCode !== 200) throw statusError(statusCode);
  if (/^(text\/html|application\/xhtml)/i.test(headers['content-type'] ?? '')) throw fail(WEB_PAGE);
  if (!['', 'identity'].includes(headers['content-encoding'] ?? ''))
    throw fail('The server sent the file compressed in transit. Use a direct download link.');
  const length = headers['content-length'];
  const total = length === undefined ? null : Number(length);
  if (total > maxBytes) throw fail(TOO_LARGE);
  return total;
}

// Counts bytes, enforces the limit and checks that the file starts like a zip archive.
function inspector({ maxBytes, onChunk }) {
  let bytes = 0;
  let head = Buffer.alloc(0);
  const isZip = () => head.length >= 2 && head[0] === 0x50 && head[1] === 0x4b;
  return new Transform({
    transform(chunk, encoding, callback) {
      bytes += chunk.length;
      if (head.length < 2) head = Buffer.concat([head, chunk.subarray(0, 2 - head.length)]);
      if (head.length >= 2 && !isZip()) return callback(fail(WEB_PAGE));
      if (bytes > maxBytes) return callback(fail(TOO_LARGE));
      onChunk(chunk.length, bytes);
      callback(null, chunk);
    },
    flush(callback) {
      callback(isZip() ? null : fail(WEB_PAGE));
    },
  });
}

export function progressReporter(onProgress, total, fileName, clock = Date.now) {
  let last = 0;
  let lastBytes = 0;
  let speed = null;
  return (bytes) => {
    const now = clock();
    if (last && now - last < PROGRESS_MS) return;
    if (last) {
      const current = ((bytes - lastBytes) * 1000) / (now - last);
      speed = speed === null ? current : speed * 0.7 + current * 0.3;
    }
    last = now;
    lastBytes = bytes;
    onProgress?.({
      bytes,
      total,
      bytesPerSecond: speed === null ? null : Math.round(speed),
      fileName,
    });
  };
}

function friendly(error) {
  if (error instanceof DownloadError) return error;
  // checkedAddresses() already speaks to the user and carries no error code.
  if (!error.code) return error;
  if (error.code === 'ECONNREFUSED')
    return fail('The server refused the connection. Check the link and try again.');
  if (error.code === 'ENOSPC') return fail('The server has no space left to store this file.');
  if (/CERT|TLS|SSL|SELF_SIGNED|VERIFY/.test(error.code))
    return fail('The secure connection to that server failed: its certificate is not valid.');
  if (['ECONNRESET', 'EPIPE', 'ERR_STREAM_PREMATURE_CLOSE'].includes(error.code))
    return fail(CUT_OFF);
  return fail('The file could not be downloaded from that link. Try again.');
}

export async function downloadTo(url, path, options = {}) {
  const {
    signal,
    onProgress,
    allowPrivate = false,
    resolve,
    isPublic,
    maxBytes = GIB,
    timeoutMs = 30 * 60_000,
    stallMs = 60_000,
    maxRedirects = 5,
  } = options;
  const stop = new AbortController();
  const cancel = () => stop.abort(signal.reason);
  if (signal?.aborted) cancel();
  signal?.addEventListener('abort', cancel, { once: true });
  const deadline = setTimeout(
    () => stop.abort(fail('The download took too long and was stopped.')),
    timeoutMs,
  );
  const stall = setTimeout(
    () => stop.abort(fail('The server stopped sending the file. Try the download again.')),
    stallMs,
  );
  const part = `${path}.part`;
  try {
    const { response, url: finalUrl } = await follow(url, {
      signal: stop.signal,
      allowPrivate,
      resolve,
      isPublic,
      maxRedirects,
    });
    let total;
    try {
      total = checkResponse(response, maxBytes);
    } catch (error) {
      response.destroy();
      throw error;
    }
    stall.refresh();
    const fileName = fileNameFrom(response.headers['content-disposition'], finalUrl);
    const report = progressReporter(onProgress, total, fileName);
    report(0);
    let bytes = 0;
    const counter = inspector({
      maxBytes,
      onChunk(length, sum) {
        bytes = sum;
        stall.refresh();
        report(sum);
      },
    });
    await pipeline(response, counter, createWriteStream(part, { mode: 0o600 }), {
      signal: stop.signal,
    });
    if (total !== null && bytes !== total) throw fail(CUT_OFF);
    await rename(part, path);
    return { bytes, total, fileName };
  } catch (error) {
    await rm(part, { force: true });
    throw stop.signal.aborted ? stop.signal.reason : friendly(error);
  } finally {
    clearTimeout(deadline);
    clearTimeout(stall);
    signal?.removeEventListener('abort', cancel);
  }
}
