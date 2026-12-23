import type { IncomingHttpHeaders, IncomingMessage } from 'node:http'
import { isIP } from 'node:net'
import type { TLSSocket } from 'node:tls'
import type { BodyParams } from './body.js'
import parseUrlencoded, { type UrlencodedOptions, type UrlencodedParams } from './urlencoded.js'

/**
 * Origin of an absolute URL, capturing the host. Clients may send one as request target, which
 * servers must accept.
 */
const ORIGIN = /^https?:\/\/([^/?]*)/i

/**
 * Domain name, IPv4 address or bracketed IPv6 address in lowercase, with an optional port.
 */
const HOST = /^(?:[a-z\d._-]+|\[[a-f\d:.]+\])(?::\d*)?$/

/**
 * Whether a host is safe to use in URLs. An empty host is valid, since HTTP/1.0 allows it.
 *
 * @internal
 */
export function isValidHost(host: string): boolean {
  return host === '' || HOST.test(host)
}

/**
 * Settings for how a request is interpreted.
 */
export interface RequestOptions {
  /**
   * Number of parts in the top-level domain, such as 1 for `com` and 2 for `co.uk`.
   * Defaults to 1.
   */
  tldLength?: number

  /**
   * Whether to read protocol and host from the `x-forwarded-proto` and `x-forwarded-host`
   * headers. Defaults to false.
   *
   * Only enable this behind a proxy that sets or removes both headers, since clients can
   * otherwise fake them.
   */
  trustProxy?: boolean

  /**
   * Limits for parsing the query string. Defaults to the parser's own limits.
   */
  urlencoded?: UrlencodedOptions
}

/**
 * Incoming HTTP request.
 *
 * Thin proxy over Node's `IncomingMessage`, which is available as `raw`.
 *
 * ```ts
 * ctx.request.method // 'GET'
 * ctx.request.url // 'https://example.com/posts?page=2'
 * ctx.request.pathname // '/posts'
 * ctx.request.query.page // '2'
 * ctx.request.get('accept') // 'text/html'
 * ```
 */
export default class Request {
  /**
   * Node's own request object.
   */
  readonly raw: IncomingMessage

  /**
   * Number of parts in the top-level domain, such as 1 for `com` and 2 for `co.uk`.
   *
   * Can be changed at any time, and `domain` and `subdomain` follow.
   *
   * ```ts
   * ctx.request.domain // 'co.uk'
   * ctx.request.tldLength = 2
   * ctx.request.domain // 'example.co.uk'
   * ```
   */
  tldLength: number

  readonly #trustProxy: boolean

  /**
   * Limits for parsing the query string.
   */
  readonly #urlencoded: UrlencodedOptions

  /**
   * Parsed urlencoded, multipart or JSON body, available to all middleware. Empty if there is none, or if
   * it has another type, which can be read from `raw`.
   *
   * Uploaded files are instances of `UploadedFile`, and are deleted when the response closes.
   * JSON that isn't an object, such as an array, is stored under `_json`.
   *
   * ```ts
   * // user[name]=Ada, or { "user": { "name": "Ada" } }
   * ctx.request.body // { user: { name: 'Ada' } }
   * ```
   */
  body: BodyParams = Object.create(null)

  /**
   * Wrap Node's raw request.
   *
   * @internal
   */
  constructor(raw: IncomingMessage, options: RequestOptions = {}) {
    this.raw = raw
    this.tldLength = options.tldLength ?? 1
    this.#trustProxy = options.trustProxy ?? false
    this.#urlencoded = options.urlencoded ?? {}
  }

  /**
   * HTTP method, such as `GET`.
   */
  get method(): string {
    return this.raw.method ?? 'GET'
  }

  /**
   * Full URL, such as `https://www.example.com:3000/posts?page=2`.
   */
  get url(): string {
    // `OPTIONS *` is about the server as a whole, so it has no path.
    this.#url ??= `${this.protocol}://${this.host}${this.path === '*' ? '' : this.path}`
    return this.#url
  }
  #url?: string

  /**
   * Whether the client connected over HTTPS.
   */
  get secure(): boolean {
    return this.protocol === 'https'
  }

  /**
   * Protocol the client used, without colon.
   */
  get protocol(): 'http' | 'https' {
    if (this.#protocol === undefined) {
      const forwarded = this.#forwarded('x-forwarded-proto')?.toLowerCase()
      const encrypted = (this.raw.socket as Partial<TLSSocket>).encrypted === true
      this.#protocol =
        forwarded === 'http' || forwarded === 'https' ? forwarded : encrypted ? 'https' : 'http'
    }
    return this.#protocol
  }
  #protocol?: 'http' | 'https'

  /**
   * Host in lowercase, including the port if the client sent one, such as
   * `www.example.com:3000`.
   *
   * It comes from the client, so don't trust it to be one of your own. The app refuses requests
   * where it has invalid characters with a 400 error. Empty if the client didn't send a host, which
   * only HTTP/1.0 allows.
   */
  get host(): string {
    this.#host ??= (
      this.#forwarded('x-forwarded-host') ??
      // The host of an absolute target takes precedence over the header.
      ORIGIN.exec(this.#target)?.[1] ??
      // HTTP/2 has this in place of the host header.
      this.get(':authority') ??
      this.get('host') ??
      ''
    ).toLowerCase()
    return this.#host
  }
  #host?: string

  /**
   * Host without the port, such as `www.example.com`. IPv6 addresses keep their brackets.
   */
  get hostname(): string {
    this.#hostname ??= this.host.replace(/:\d*$/, '')
    return this.#hostname
  }
  #hostname?: string

  /**
   * Domain without subdomains, such as `example.com`. Undefined for IP addresses.
   *
   * Set `tldLength` to 2 for top-level domains such as `co.uk`.
   */
  get domain(): string | undefined {
    return this.#labels.slice(-this.tldLength - 1).join('.') || undefined
  }

  /**
   * Everything before the domain, such as `www` or `api.staging`. Empty if there is none.
   */
  get subdomain(): string {
    return this.#labels.slice(0, -this.tldLength - 1).join('.')
  }

  /**
   * Path including the query string, such as `/posts?page=2`.
   */
  get path(): string {
    if (this.#path === undefined) {
      const path = this.#target.replace(ORIGIN, '')
      this.#path = path === '' || path.startsWith('?') ? `/${path}` : path
    }
    return this.#path
  }
  #path?: string

  /**
   * Path without the query string, such as `/posts`. It is not percent-decoded.
   */
  get pathname(): string {
    this.#pathname ??= this.path.split('?', 1)[0] ?? ''
    return this.#pathname
  }
  #pathname?: string

  /**
   * Parsed query string, with nested names expanded the same way as in Ruby on Rails.
   *
   * ```ts
   * // /posts?filter[tags][]=a&filter[tags][]=b
   * ctx.request.query // { filter: { tags: ['a', 'b'] } }
   * ```
   *
   * @throws {UrlencodedError} If the query string is malformed or exceeds a limit.
   */
  get query(): UrlencodedParams {
    this.#query ??= parseUrlencoded(this.path.slice(this.pathname.length + 1), this.#urlencoded)
    return this.#query
  }
  #query?: UrlencodedParams

  /**
   * All headers, keyed by lowercase name.
   */
  get headers(): IncomingHttpHeaders {
    return this.raw.headers
  }

  /**
   * Get a header by its case-insensitive name.
   *
   * Headers that Node keeps as a list are joined with a comma.
   */
  get(name: string): string | undefined {
    const key = name.toLowerCase()
    // Avoids returning inherited members for names such as `constructor`.
    if (!Object.hasOwn(this.headers, key)) return undefined
    const value = this.headers[key]
    return Array.isArray(value) ? value.join(', ') : value
  }

  /**
   * Get a header set by a proxy, if proxies are trusted.
   *
   * Uses the last value, which the nearest proxy added. Clients can fake the earlier ones.
   */
  #forwarded(name: string): string | undefined {
    if (!this.#trustProxy) return undefined
    return this.get(name)?.split(',').at(-1)?.trim() || undefined
  }

  /**
   * Request target as sent by the client, usually the path and query string.
   */
  get #target(): string {
    return this.raw.url ?? '/'
  }

  /**
   * Parts of the hostname, such as `www`, `example` and `com`. Empty for IP addresses.
   */
  get #labels(): string[] {
    this.#labelsCache ??= isIP(this.hostname.replace(/^\[|\]$/g, ''))
      ? []
      : this.hostname.split('.')
    return this.#labelsCache
  }
  #labelsCache?: string[]
}
