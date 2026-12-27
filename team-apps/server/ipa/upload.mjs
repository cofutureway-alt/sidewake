// Stores one chunk of a browser upload at its place in the file.
import { open } from 'node:fs/promises';

export const MAX_CHUNK = 8 * 1024 ** 2;

export class ChunkError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const outOfOrder = (stored) =>
  new ChunkError(
    409,
    'chunk_out_of_order',
    `This part does not follow what is already stored (${stored} bytes). Continue from there.`,
  );

// Leaves the request readable after an error, so the answer can still be sent.
const chunksOf = (readable) =>
  readable.iterator ? readable.iterator({ destroyOnReturn: false }) : readable;

/**
 * Accepts a chunk that starts at `stored` or repeats a stored range.
 * Returns the number of bytes now stored.
 */
export async function storeChunk({ path, offset, stored, size, readable }) {
  if (offset > stored) throw outOfOrder(stored);
  const repeat = offset < stored;
  const handle = repeat ? null : await open(path, 'r+');
  let length = 0;
  try {
    for await (const chunk of chunksOf(readable)) {
      if (length + chunk.length > MAX_CHUNK)
        throw new ChunkError(413, 'chunk_too_large', 'One part of an upload can be 8 MB at most.');
      if (repeat && offset + length + chunk.length > stored) throw outOfOrder(stored);
      if (offset + length + chunk.length > size)
        throw new ChunkError(
          413,
          'file_too_large',
          'This file is longer than the size that was announced. Start the upload again.',
        );
      if (handle) {
        let done = 0;
        while (done < chunk.length) {
          const position = offset + length + done;
          done += (await handle.write(chunk, done, chunk.length - done, position)).bytesWritten;
        }
      }
      length += chunk.length;
    }
  } catch (error) {
    await handle?.truncate(stored);
    if (error instanceof ChunkError || error.code === 'ENOSPC') throw error;
    throw new ChunkError(
      400,
      'chunk_interrupted',
      'The upload was interrupted. Send that part again.',
    );
  } finally {
    await handle?.close();
  }
  return repeat ? stored : offset + length;
}
