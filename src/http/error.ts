import { STATUS_CODES } from 'node:http'

/**
 * Settings for an `HttpError`.
 */
export interface HttpErrorOptions {
  /**
   * Whether the message is safe to show to the client. Defaults to true for client errors (4xx)
   * and false for server errors (5xx).
   */
  expose?: boolean

  /**
   * Headers to send with the error response, such as `allow` for 405 or `retry-after` for 429.
   */
  headers?: Record<string, number | string | readonly string[]>

  /**
   * The error that led to this one.
   */
  cause?: unknown
}

/**
 * An error that becomes an HTTP error response when thrown from middleware. The response gets
 * its status and headers. Its message is shown to the client when `expose` is true, and the
 * status text is shown otherwise. With `exposeErrors` set, the stack is shown either way.
 *
 * ```ts
 * throw new HttpError(404)
 * throw new HttpError(422, 'Email is required')
 * throw new HttpError(405, undefined, { headers: { allow: 'GET, HEAD' } })
 * throw new HttpError(502, 'Payment provider is down', { cause: error })
 * ```
 */
export default class HttpError extends Error {
  /**
   * HTTP status code, from 400 to 599.
   */
  readonly status: number

  /**
   * Whether the message is safe to show to the client.
   */
  readonly expose: boolean

  /**
   * Headers to send with the error response.
   */
  readonly headers: Readonly<Record<string, number | string | readonly string[]>>

  /**
   * Create an error for a status. The message defaults to the status text, such as `Not Found`.
   *
   * @throws {RangeError} When the status is not an integer from 400 to 599.
   */
  constructor(status: number, message?: string, options: HttpErrorOptions = {}) {
    if (!Number.isInteger(status) || status < 400 || status > 599) {
      throw new RangeError(`HttpError status must be an integer from 400 to 599, got ${status}`)
    }

    super(message ?? STATUS_CODES[status] ?? 'Error', { cause: options.cause })
    this.name = 'HttpError'
    this.status = status
    this.expose = options.expose ?? status < 500
    this.headers = options.headers ?? {}
  }
}
