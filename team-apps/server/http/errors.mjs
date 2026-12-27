import multer from 'multer';
import { z } from 'zod';
import { HttpError } from '../lib/http-error.mjs';
import { say } from '../messages/index.mjs';

// The multipart reader reports a broken body with a plain Error and no status.
const BROKEN_MULTIPART = new Set([
  'Malformed content type',
  'Malformed part header',
  'Multipart: Boundary not found',
  'Unexpected end of file',
  'Unexpected end of form',
]);

function describe(error) {
  if (error instanceof HttpError) return [error.status, error.code, error.message];
  if (error instanceof z.ZodError) return [400, 'invalid_input', say('error.input')];
  if (error instanceof multer.MulterError)
    return error.code === 'LIMIT_FILE_SIZE'
      ? [413, 'too_large', say('error.tooLarge')]
      : [400, 'bad_file', say('error.file')];
  if (error.type === 'entity.parse.failed') return [400, 'bad_json', say('error.json')];
  if (error.type === 'entity.too.large') return [413, 'too_large', say('error.tooLarge')];
  if (BROKEN_MULTIPART.has(error.message)) return [400, 'bad_file', say('error.file')];
  // Express and its body readers mark what the caller got wrong, such as a bad %-escape.
  if (error.status >= 400 && error.status < 500) return [400, 'bad_request', say('error.request')];
  return null;
}

export function errorHandler(error, req, res, next) {
  if (res.headersSent) return next(error);
  let known = describe(error);
  if (!known) {
    console.error('[api-error]', req.method, req.path, error.code || error.name || 'Error');
    known = [500, 'server_error', say('error.unexpected')];
  }
  const [status, code, message] = known;
  res.status(status).json({ error: message, code });
}
