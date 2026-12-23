import type { IncomingMessage } from 'node:http'
import HttpError from './error.js'

/**
 * Iterate over the body of a request.
 *
 * Iterating over the request itself closes the connection when stopped early, so the client
 * would never see the error response. This discards the rest of the body instead.
 *
 * @throws {HttpError} With status 400 if the client disconnects before the end.
 * @internal
 */
export async function* readChunks(raw: IncomingMessage): AsyncGenerator<Buffer, void> {
  try {
    for await (const chunk of raw.iterator({ destroyOnReturn: false })) yield chunk
  } catch (cause) {
    throw new HttpError(400, 'Request was aborted', { cause })
  } finally {
    raw.resume()
  }
}

/**
 * Bytes collected from many chunks.
 *
 * Copies every chunk. Keeping the chunks instead would keep the buffers they are part of, so a
 * client could fill the memory by sending a few bytes at a time.
 *
 * @internal
 */
export class Bytes {
  #buffer = Buffer.alloc(0)

  #length = 0

  /**
   * Add a chunk to the end.
   */
  append(chunk: Uint8Array): void {
    const length = this.#length + chunk.length
    if (length > this.#buffer.length) {
      const grown = Buffer.allocUnsafe(Math.max(length, this.#buffer.length * 2))
      grown.set(this.#buffer.subarray(0, this.#length))
      this.#buffer = grown
    }
    this.#buffer.set(chunk, this.#length)
    this.#length = length
  }

  /**
   * Get everything added so far.
   */
  toBuffer(): Buffer {
    return this.#buffer.subarray(0, this.#length)
  }
}
