import type Request from './request.js'
import type Response from './response.js'
import SealedCookies, { encryption, signature } from './sealed.js'

/**
 * Characters allowed in a cookie name, from RFC 6265.
 */
const NAME = /^[\w!#$%&'*+.^`|~-]+$/

/**
 * Printable ASCII except semicolon, which would start a new attribute.
 */
const PATH = /^\/[\x20-\x3a\x3c-\x7e]*$/

const DOMAIN = /^\.?[a-z\d.-]+$/i

/**
 * Maximum size in bytes of name and value together. Browsers silently ignore larger cookies.
 */
const MAX_SIZE = 4096

const SAME_SITE = { strict: 'Strict', lax: 'Lax', none: 'None' } as const

/**
 * Settings for a cookie.
 */
export interface CookieOptions {
  /**
   * Seconds until the cookie expires. Without `maxAge` and `expires`, it lasts until the browser
   * is closed.
   */
  maxAge?: number

  /**
   * When the cookie expires. Browsers ignore it if `maxAge` is set too.
   */
  expires?: Date

  /**
   * Path the cookie is sent to, including everything below it. Defaults to `/`.
   */
  path?: string

  /**
   * Domain the cookie is sent to, including its subdomains. Defaults to only the current host.
   */
  domain?: string

  /**
   * Whether the cookie is only sent over HTTPS. Defaults to true if the request was made over
   * HTTPS or `sameSite` is `none`, which browsers require it for.
   *
   * Behind a proxy that handles HTTPS, this needs `http.trustProxy`.
   */
  secure?: boolean

  /**
   * Whether the cookie is hidden from JavaScript in the browser. Defaults to true.
   */
  httpOnly?: boolean

  /**
   * Whether the cookie is sent with requests that come from other sites. Defaults to `lax`, which
   * only sends it when the user follows a link.
   */
  sameSite?: 'strict' | 'lax' | 'none'
}

/**
 * Cookies sent by the client, and changes to send back.
 *
 * Changes are visible right away, so `get()` returns what was last set. Clients can read and
 * change the values, so use `signed` or `encrypted` for anything you need to trust.
 *
 * ```ts
 * ctx.cookies.set('theme', 'dark', { maxAge: 60 * 60 * 24 * 365 })
 * ctx.cookies.get('theme') // 'dark'
 * ctx.cookies.has('theme') // true
 * ctx.cookies.delete('theme')
 * ```
 */
export default class Cookies {
  readonly #request: Request

  readonly #response: Response

  readonly #secrets: () => readonly string[]

  /**
   * Headers sent for each cookie, so setting it again replaces the header. Cookies with the same
   * name but another domain or path are different cookies.
   */
  readonly #sent = new Map<string, string>()

  /**
   * Read cookies from a request and write them to a response. `secrets` is only called when
   * signed or encrypted cookies are used.
   *
   * @internal
   */
  constructor(request: Request, response: Response, secrets: () => readonly string[]) {
    this.#request = request
    this.#response = response
    this.#secrets = secrets
  }

  /**
   * Cookies that clients can read, but not change. Needs the `http.cookies.secret` configuration.
   *
   * ```ts
   * ctx.cookies.signed.set('user', '42', { maxAge: 3600 })
   * ctx.cookies.signed.get('user') // '42', or undefined if it was changed
   * ```
   *
   * @throws {Error} If no secret is configured.
   */
  get signed(): SealedCookies {
    this.#signed ??= new SealedCookies(this, signature, this.#secrets())
    return this.#signed
  }
  #signed?: SealedCookies

  /**
   * Cookies that clients can neither read nor change. Needs the `http.cookies.secret` configuration.
   *
   * ```ts
   * ctx.cookies.encrypted.set('email', 'ada@example.com')
   * ctx.cookies.encrypted.get('email') // 'ada@example.com'
   * ```
   *
   * @throws {Error} If no secret is configured.
   */
  get encrypted(): SealedCookies {
    this.#encrypted ??= new SealedCookies(this, encryption, this.#secrets())
    return this.#encrypted
  }
  #encrypted?: SealedCookies

  /**
   * Get the value of a cookie. Names are case-sensitive.
   */
  get(name: string): string | undefined {
    return this.#values.get(name)
  }

  /**
   * Whether a cookie exists. Names are case-sensitive.
   */
  has(name: string): boolean {
    return this.#values.has(name)
  }

  /**
   * Set a cookie, replacing any existing one. The value can be any text, since it is
   * percent-encoded.
   *
   * ```ts
   * ctx.cookies.set('theme', 'dark')
   * ctx.cookies.set('theme', 'dark', { maxAge: 3600, sameSite: 'strict' })
   * ```
   *
   * @throws {TypeError} If the name or an option is invalid.
   * @throws {RangeError} If the name and encoded value are larger than 4096 bytes together.
   * @throws If the headers have already been sent.
   */
  set(name: string, value: string, options: CookieOptions = {}): this {
    this.#send(name, value, options)
    this.#values.set(name, value)
    return this
  }

  /**
   * Delete a cookie. Browsers only do so if `path` and `domain` are the same as when it was set.
   *
   * ```ts
   * ctx.cookies.delete('theme')
   * ctx.cookies.delete('theme', { domain: 'example.com' })
   * ```
   *
   * @throws {TypeError} If the name or an option is invalid.
   * @throws If the headers have already been sent.
   */
  delete(name: string, options: Omit<CookieOptions, 'maxAge' | 'expires'> = {}): this {
    this.#send(name, '', { ...options, maxAge: 0, expires: new Date(0) })
    this.#values.delete(name)
    return this
  }

  /**
   * Current values by name: those the client sent, with changes applied.
   */
  get #values(): Map<string, string> {
    this.#valuesCache ??= parse(this.#request.get('cookie') ?? '')
    return this.#valuesCache
  }
  #valuesCache?: Map<string, string>

  /**
   * Add a `set-cookie` header, replacing the one sent earlier for the same cookie. Headers that
   * were set directly on the response are kept.
   */
  #send(name: string, value: string, options: CookieOptions): void {
    const secure = options.secure ?? (this.#request.secure || options.sameSite === 'none')
    const header = serialize(name, value, { ...options, secure })

    const domain = options.domain?.toLowerCase().replace(/^\./, '') ?? ''
    const key = `${name};${domain};${options.path ?? '/'}`
    const previous = this.#sent.get(key)
    const headers = [this.#response.get('set-cookie') ?? []].flat().map(String)

    this.#response.set('set-cookie', [...headers.filter((other) => other !== previous), header])
    this.#sent.set(key, header)
  }
}

/**
 * Parse a `cookie` header. Parts that aren't cookies are skipped, since other apps on the same
 * domain can set anything.
 */
function parse(header: string): Map<string, string> {
  const values = new Map<string, string>()
  for (const part of header.split(';')) {
    const index = part.indexOf('=')
    if (index === -1) continue
    const name = part.slice(0, index).trim()
    // Browsers send the cookie with the most specific path first.
    if (name === '' || values.has(name)) continue
    const value = part.slice(index + 1).trim()
    values.set(name, decode(value.replace(/^"(.*)"$/, '$1')))
  }
  return values
}

/**
 * Percent-decode a value, or return it as it is if it isn't encoded correctly.
 */
function decode(value: string): string {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

/**
 * Create the value of a `set-cookie` header.
 */
function serialize(name: string, value: string, options: CookieOptions): string {
  const { maxAge, expires, path = '/', domain, secure, httpOnly = true, sameSite = 'lax' } = options

  if (!NAME.test(name)) throw new TypeError(`Invalid cookie name ${JSON.stringify(name)}`)
  if (!PATH.test(path)) throw new TypeError(`Invalid cookie path ${JSON.stringify(path)}`)
  if (domain !== undefined && !DOMAIN.test(domain)) {
    throw new TypeError(`Invalid cookie domain ${JSON.stringify(domain)}`)
  }
  if (maxAge !== undefined && !Number.isInteger(maxAge)) {
    throw new TypeError(`Cookie maxAge must be an integer, got ${maxAge}`)
  }
  if (expires !== undefined && Number.isNaN(expires.getTime())) {
    throw new TypeError('Cookie expires must be a valid date')
  }
  if (!Object.hasOwn(SAME_SITE, sameSite)) {
    throw new TypeError(`Cookie sameSite must be strict, lax or none, got ${sameSite}`)
  }

  const encoded = encodeURIComponent(value)
  if (name.length + encoded.length > MAX_SIZE) {
    throw new RangeError(`Cookie "${name}" exceeds the limit of ${MAX_SIZE} bytes`)
  }

  const parts = [`${name}=${encoded}`, `Path=${path}`]
  if (domain !== undefined) parts.push(`Domain=${domain}`)
  if (maxAge !== undefined) parts.push(`Max-Age=${maxAge}`)
  if (expires !== undefined) parts.push(`Expires=${expires.toUTCString()}`)
  if (secure) parts.push('Secure')
  if (httpOnly) parts.push('HttpOnly')
  parts.push(`SameSite=${SAME_SITE[sameSite]}`)
  return parts.join('; ')
}
