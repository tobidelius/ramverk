import { createKey, type StoreKey } from './store.js'

/**
 * Configuration values known by the framework.
 *
 * Packages and applications can add their own keys through module augmentation, which gives
 * `app.get()` and `app.set()` full type safety for those keys.
 *
 * ```ts
 * declare module 'ramverk' {
 *   interface Configuration {
 *     'db.url': string
 *   }
 * }
 *
 * app.set('db.url', 'postgres://localhost/app')
 * app.get('db.url') // string
 * ```
 *
 * @see config for typed keys that do not need augmentation.
 */
export interface Configuration {
  /**
   * Expose error details, such as messages and stack traces, in responses.
   *
   * Enabled in the `development` and `test` environments, and `development` is the default when
   * `NODE_ENV` is not set. Set `NODE_ENV=production` in production, or set this to false, so
   * stack traces don't reach clients.
   */
  exposeErrors: boolean

  /**
   * Number of dot-separated parts in the top-level domain, used when resolving subdomains.
   */
  'http.tldLength': number

  /**
   * Trust `x-forwarded-*` headers set by a reverse proxy.
   */
  'http.trustProxy': boolean

  /**
   * Add an `etag` to successful GET and HEAD responses with text or bytes as body, so clients
   * that already have the same content get an empty 304 response.
   *
   * Defaults to true. Responses that have an `etag`, or `no-store` in `cache-control`, are left
   * as they are.
   */
  'http.etag': boolean

  /**
   * Secret that signs and encrypts cookies, of at least 32 characters. It has no default, and
   * is only needed for `ctx.cookies.signed` and `ctx.cookies.encrypted`.
   *
   * Create one with `openssl rand -hex 32`, and keep it out of the source code. Anyone who has it
   * can read and fake cookies.
   *
   * To change it without losing existing cookies, use a list with the new secret first. The
   * first one is used for new cookies, and the others only to read old ones.
   */
  'http.cookies.secret': string | readonly string[]

  /**
   * Maximum size in bytes of urlencoded input, like the query string.
   *
   * Defaults to 4 MiB. Larger input is refused with a 400 error.
   */
  'http.urlencoded.maxSize': number

  /**
   * Maximum number of `&`-separated parameters in urlencoded input, like the query string.
   *
   * Defaults to 4096. More parameters are refused with a 400 error. Applies to form bodies too,
   * where multipart fields and files count as parameters.
   */
  'http.urlencoded.maxParams': number

  /**
   * Maximum levels in a urlencoded parameter name, where `a[b][c]` has three.
   *
   * Defaults to 32. Deeper names are refused with a 400 error. Applies to form bodies too.
   */
  'http.urlencoded.maxDepth': number

  /**
   * Maximum size in bytes of a JSON or urlencoded request body, and of all fields of a
   * multipart body together, files not included.
   *
   * Defaults to 1 MiB. Larger bodies are refused with a 413 error.
   */
  'http.body.maxSize': number

  /**
   * Maximum size in bytes of each file uploaded in a multipart body.
   *
   * Defaults to 100 MiB. Larger files are refused with a 413 error.
   */
  'http.body.maxFileSize': number

  /**
   * Maximum number of files uploaded in a multipart body.
   *
   * Defaults to 20. More files are refused with a 413 error.
   */
  'http.body.maxFiles': number

  /**
   * Maximum size in bytes of a whole multipart body, with all files and fields together.
   *
   * Defaults to 110 MiB, which leaves room for one file of the default maximum size. Larger
   * bodies are refused with a 413 error, before reading anything if the client sends the size.
   */
  'http.body.maxMultipartSize': number

  /**
   * Directories with templates for `app.render()` and `ctx.render()`. A template is taken from
   * the first one that has it.
   *
   * Defaults to `views`, relative to where the process was started.
   */
  'views.paths': readonly (string | URL)[]

  /**
   * Layout for templates that don't choose one themselves, or false for none.
   *
   * Defaults to false.
   */
  'views.layout': string | false

  /**
   * Read templates only once, so changes need a restart.
   *
   * Defaults to true, except in the `development` environment.
   */
  'views.cache': boolean
}

/**
 * Typed key for a configuration value, read and written with `app.get()` and `app.set()`.
 *
 * @see config to create one.
 */
export type ConfigKey<T> = StoreKey<T, 'config'>

/**
 * Create a typed configuration key.
 *
 * Use it instead of augmenting `Configuration` when the key should stay private to a module or
 * package. Give a default value to make the key always readable. Without a default, reading
 * the key before it has been set throws.
 *
 * The default is shared by every app, so prefer values that are not changed in place.
 *
 * ```ts
 * export const databaseUrl = config<string>('db.url')
 * export const poolSize = config('db.poolSize', 10)
 *
 * app.set(databaseUrl, 'postgres://localhost/app')
 * app.get(databaseUrl) // string
 * app.get(poolSize) // number, 10 until set
 * ```
 */
export function config<T>(name: string, ...defaultValue: [] | [T]): ConfigKey<T> {
  if (defaultValue.length === 0) return createKey(name)
  const [value] = defaultValue
  return createKey(name, () => value)
}
