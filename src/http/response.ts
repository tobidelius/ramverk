import type { OutgoingHttpHeaders, ServerResponse } from 'node:http'
import { Readable } from 'node:stream'

/**
 * What a response can send: text, bytes such as a `Buffer`, a stream, or null for nothing.
 */
export type ResponseBody = string | Uint8Array | Readable | null

/**
 * Outgoing HTTP response.
 *
 * Thin proxy over Node's `ServerResponse`, which is available as `raw`.
 *
 * ```ts
 * ctx.response.status = 201
 * ctx.response.set('location', '/posts/1')
 * ctx.response.body = 'Created'
 * ```
 */
export default class Response {
  /**
   * Node's own response object.
   */
  readonly raw: ServerResponse

  /**
   * Wrap Node's raw response.
   *
   * @internal
   */
  constructor(raw: ServerResponse) {
    this.raw = raw
  }

  /**
   * HTTP status code. Defaults to 200.
   */
  get status(): number {
    return this.raw.statusCode
  }

  /**
   * Set the HTTP status code.
   *
   * ```ts
   * ctx.response.status = 404
   * ```
   */
  set status(code: number) {
    this.raw.statusCode = code
  }

  /**
   * Body to send once all middleware has run. Defaults to null, which sends an empty body.
   */
  get body(): ResponseBody {
    return this.#body
  }

  /**
   * Set the body, replacing any existing one.
   *
   * Removes `content-length`, since it belongs to the old body: set it after the body when you
   * know the length of a stream. Streams are destroyed when the response closes, even if they
   * were replaced or never sent. Objects are not converted to JSON.
   *
   * Text is sent as `text/plain` unless you set `content-type`. Bytes and streams have no
   * default, so set it for those.
   *
   * ```ts
   * ctx.response.body = 'Hello'
   * ctx.response.body = createReadStream('video.mp4')
   *
   * ctx.response.set('content-type', 'application/json')
   * ctx.response.body = JSON.stringify({ id: 1 })
   * ```
   */
  set body(body: ResponseBody) {
    if (!this.raw.headersSent) this.raw.removeHeader('content-length')

    this.#body = body
    if (!(body instanceof Readable) || this.#streams.has(body)) return

    // Without a listener, a stream that fails before it is sent would crash the process. The
    // error is kept in `stream.errored`.
    body.on('error', () => {})

    if (this.raw.destroyed) {
      body.destroy()
      return
    }

    // A replaced stream is kept open until the response closes, since it may be piped into the
    // new body.
    if (this.#streams.size === 0) {
      this.raw.once('close', () => {
        for (const stream of this.#streams) stream.destroy()
      })
    }
    this.#streams.add(body)
  }
  #body: ResponseBody = null

  /**
   * Every stream that has been used as body.
   */
  readonly #streams = new Set<Readable>()

  /**
   * Copy of all headers set so far, keyed by lowercase name.
   */
  get headers(): OutgoingHttpHeaders {
    return this.raw.getHeaders()
  }

  /**
   * Whether the status and headers have been sent and can no longer change.
   */
  get headersSent(): boolean {
    return this.raw.headersSent
  }

  /**
   * Get a header by its case-insensitive name.
   */
  get(name: string): number | string | string[] | undefined {
    return this.raw.getHeader(name)
  }

  /**
   * Whether a header has been set. The name is case-insensitive.
   */
  has(name: string): boolean {
    return this.raw.hasHeader(name)
  }

  /**
   * Set a header, replacing any existing value. Use an array to send the header several times.
   *
   * ```ts
   * ctx.response.set('cache-control', 'no-store')
   * ctx.response.set('set-cookie', ['a=1', 'b=2'])
   * ```
   *
   * @throws If the headers have already been sent.
   */
  set(name: string, value: number | string | readonly string[]): this {
    this.raw.setHeader(name, value)
    return this
  }

  /**
   * Add a value to a header, keeping any existing values.
   *
   * ```ts
   * ctx.response.append('set-cookie', 'a=1').append('set-cookie', 'b=2')
   * ```
   *
   * @throws If the headers have already been sent.
   */
  append(name: string, value: string | readonly string[]): this {
    this.raw.appendHeader(name, value)
    return this
  }

  /**
   * Remove a header.
   *
   * @throws If the headers have already been sent.
   */
  remove(name: string): this {
    this.raw.removeHeader(name)
    return this
  }
}
