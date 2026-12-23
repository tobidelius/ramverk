import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  hkdfSync,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto'
import type Cookies from './cookies.js'
import type { CookieOptions } from './cookies.js'

const CIPHER = 'aes-256-gcm'

const KEY_LENGTH = 32

const NONCE_LENGTH = 12

const TAG_LENGTH = 16

/**
 * Way to protect text from being changed. The name is part of the protection, so clients can't
 * use the value of one cookie as another.
 *
 * @internal
 */
export interface Seal {
  /**
   * Purpose of the keys, so a signed value is never accepted as an encrypted one.
   */
  readonly purpose: string

  /**
   * Protect text with a key.
   */
  seal(name: string, text: string, key: Buffer): string

  /**
   * Get the text back, or undefined if it wasn't sealed with this name and key.
   */
  open(name: string, sealed: string, key: Buffer): string | undefined
}

/**
 * Sign with HMAC-SHA256. Clients can read the text, but not change it.
 *
 * @internal
 */
export const signature: Seal = {
  purpose: 'ramverk signed cookie',

  seal(name, text, key) {
    const data = Buffer.from(text).toString('base64url')
    return `${data}.${sign(name, data, key).toString('base64url')}`
  },

  open(name, sealed, key) {
    const [data = '', mac = ''] = sealed.split('.')
    const actual = Buffer.from(mac, 'base64url')
    const expected = sign(name, data, key)
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return undefined
    return Buffer.from(data, 'base64url').toString()
  },
}

/**
 * Encrypt with AES-256-GCM. Clients can neither read nor change the text.
 *
 * @internal
 */
export const encryption: Seal = {
  purpose: 'ramverk encrypted cookie',

  seal(name, text, key) {
    const nonce = randomBytes(NONCE_LENGTH)
    const cipher = createCipheriv(CIPHER, key, nonce, { authTagLength: TAG_LENGTH })
    cipher.setAAD(Buffer.from(name))
    const data = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()])
    return Buffer.concat([nonce, cipher.getAuthTag(), data]).toString('base64url')
  },

  open(name, sealed, key) {
    const bytes = Buffer.from(sealed, 'base64url')
    const start = NONCE_LENGTH + TAG_LENGTH
    if (bytes.length < start) return undefined

    const nonce = bytes.subarray(0, NONCE_LENGTH)
    const decipher = createDecipheriv(CIPHER, key, nonce, { authTagLength: TAG_LENGTH })
    decipher.setAAD(Buffer.from(name))
    decipher.setAuthTag(bytes.subarray(NONCE_LENGTH, start))
    const data = decipher.update(bytes.subarray(start))
    try {
      return Buffer.concat([data, decipher.final()]).toString()
    } catch {
      return undefined
    }
  },
}

/**
 * Cookies that clients can't change, available as `ctx.cookies.signed` and
 * `ctx.cookies.encrypted`.
 *
 * Cookies that were changed, have expired or use an unknown secret are treated as missing.
 */
export default class SealedCookies {
  readonly #cookies: Cookies

  readonly #seal: Seal

  /**
   * One key for each secret. The first one seals, and all of them open.
   */
  readonly #keys: Buffer[]

  /**
   * Read and write sealed values in `cookies`.
   *
   * @internal
   */
  constructor(cookies: Cookies, seal: Seal, secrets: readonly string[]) {
    this.#cookies = cookies
    this.#seal = seal
    this.#keys = secrets.map((secret) => deriveKey(secret, seal.purpose))
  }

  /**
   * Get the value of a cookie, or undefined if it is missing or can't be trusted.
   */
  get(name: string): string | undefined {
    const sealed = this.#cookies.get(name)
    if (sealed === undefined) return undefined

    for (const key of this.#keys) {
      const text = this.#seal.open(name, sealed, key)
      if (text !== undefined) return unpack(text)
    }
    return undefined
  }

  /**
   * Whether a cookie exists and can be trusted.
   */
  has(name: string): boolean {
    return this.get(name) !== undefined
  }

  /**
   * Set a cookie, with the same options and errors as `ctx.cookies.set()`.
   *
   * `maxAge` and `expires` are also stored in the value, so clients can't use the cookie for
   * longer. Without them, a copy of the cookie works for as long as the secret does.
   */
  set(name: string, value: string, options: CookieOptions = {}): this {
    const [key] = this.#keys
    if (key === undefined) throw new Error('Configuration "http.cookies.secret" is empty')
    this.#cookies.set(name, this.#seal.seal(name, pack(value, options), key), options)
    return this
  }

  /**
   * Delete a cookie, the same way as `ctx.cookies.delete()`.
   */
  delete(name: string, options?: Omit<CookieOptions, 'maxAge' | 'expires'>): this {
    this.#cookies.delete(name, options)
    return this
  }
}

/**
 * Keys that have been derived, by purpose and secret. There are only as many as the app has
 * secrets, and deriving them again for each request takes longer than using them.
 */
const derivedKeys = new Map<string, Buffer>()

/**
 * Get the key for a purpose from a secret.
 */
function deriveKey(secret: string, purpose: string): Buffer {
  const id = `${purpose};${secret}`
  let key = derivedKeys.get(id)
  if (!key) {
    key = Buffer.from(hkdfSync('sha256', secret, '', purpose, KEY_LENGTH))
    derivedKeys.set(id, key)
  }
  return key
}

/**
 * Put the time a value expires, in milliseconds, in front of it. Empty if it doesn't.
 */
function pack(value: string, { maxAge, expires }: CookieOptions): string {
  const time = maxAge === undefined ? expires?.getTime() : Date.now() + maxAge * 1000
  return `${time ?? ''}.${value}`
}

/**
 * Get the value from packed text, or undefined if it has expired.
 */
function unpack(text: string): string | undefined {
  const index = text.indexOf('.')
  const time = text.slice(0, index)
  if (time !== '' && Number(time) <= Date.now()) return undefined
  return text.slice(index + 1)
}

/**
 * Sign data for a cookie. Names can't contain a semicolon, so the two can't be mixed up.
 */
function sign(name: string, data: string, key: Buffer): Buffer {
  return createHmac('sha256', key).update(`${name};${data}`).digest()
}
