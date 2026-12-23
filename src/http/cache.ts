import { hash } from 'node:crypto'
import type Request from './request.js'
import type Response from './response.js'

/**
 * Whether the client already has the current version of a response, based on the `etag` and
 * `last-modified` headers set so far.
 *
 * @internal
 */
export function isFresh(request: Request, response: Response): boolean {
  if (request.method !== 'GET' && request.method !== 'HEAD') return false
  if (response.status < 200 || response.status > 299) return false

  // Dates only have a precision of seconds, so they are ignored when the client has an etag.
  const known = request.get('if-none-match')
  if (known !== undefined) {
    if (known.trim() === '*') return true
    const etag = opaque(String(response.get('etag') ?? ''))
    return Array.from(known.matchAll(/"[^"]*"/g), ([match]) => match).includes(etag)
  }

  const modified = Date.parse(String(response.get('last-modified') ?? ''))
  // An invalid date is NaN, which makes this false.
  return modified <= Date.parse(request.get('if-modified-since') ?? '')
}

/**
 * Create an etag from the content of a body.
 *
 * It is weak, since a proxy may compress the body, and then removes or changes strong ones.
 *
 * @internal
 */
export function createEtag(body: string | Uint8Array): string {
  return `W/"${hash('sha256', body, 'base64url')}"`
}

/**
 * Etag without the mark for being weak, which makes no difference here.
 */
function opaque(etag: string): string {
  return etag.replace(/^W\//, '')
}
