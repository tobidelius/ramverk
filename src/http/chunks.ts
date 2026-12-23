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
export default async function* readChunks(raw: IncomingMessage): AsyncGenerator<Buffer, void> {
  try {
    for await (const chunk of raw.iterator({ destroyOnReturn: false })) yield chunk
  } catch (cause) {
    throw new HttpError(400, 'Request was aborted', { cause })
  } finally {
    raw.resume()
  }
}
