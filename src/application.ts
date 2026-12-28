import {
  STATUS_CODES,
  type IncomingMessage,
  type RequestListener,
  type ServerResponse,
} from 'node:http'
import { Readable } from 'node:stream'
import { inspect } from 'node:util'
import compose, { type Middleware } from './compose.js'
import type { Configuration } from './configuration.js'
import Ejs, { type RenderOptions } from './ejs.js'
import parseBody from './http/body.js'
import { createEtag } from './http/cache.js'
import Context from './http/context.js'
import HttpError from './http/error.js'
import { isValidHost } from './http/request.js'
import type { Params, RouteParams } from './router/match.js'
import Routes, { type Resolved } from './router/routes.js'
import Store from './store.js'

/**
 * Configuration keys that hold a limit.
 */
const LIMITS = [
  'http.urlencoded.maxSize',
  'http.urlencoded.maxParams',
  'http.urlencoded.maxDepth',
  'http.body.maxSize',
  'http.body.maxFileSize',
  'http.body.maxFiles',
  'http.body.maxMultipartSize',
] as const satisfies (keyof Configuration)[]

/**
 * Minimum length of a secret. Shorter ones could be guessed by trying.
 */
const MIN_SECRET_LENGTH = 32

/**
 * Headers that belong to the response an error replaces: they describe its body, how to cache it,
 * or what it did. Others, such as for CORS and security, are for error responses too.
 */
const REPLACED_HEADERS = [
  'accept-ranges',
  'cache-control',
  'content-digest',
  'content-disposition',
  'content-encoding',
  'content-language',
  'content-length',
  'content-location',
  'content-range',
  'content-type',
  'etag',
  'expires',
  'last-modified',
  'location',
  'set-cookie',
  'transfer-encoding',
]

/**
 * Functions that can be added with `app.on()`, by event. Return values are ignored.
 */
export interface ApplicationHooks {
  /**
   * Runs once, when the application boots, before any request is handled.
   */
  boot: (app: Application) => unknown

  /**
   * Runs for every error thrown while handling a request, client errors (4xx) included, and
   * for errors passed to `app.report()`. There is no context for errors outside a request.
   */
  error: (error: unknown, ctx?: Context) => unknown
}

/**
 * Root of a ramverk application.
 *
 * Holds the environment the application runs in, its middleware, routes and configuration.
 * Configuration is read and written on the app itself with `get()`, `set()` and `has()`.
 * Configuration, middleware and routes can't be changed once the application has booted.
 *
 * ```ts
 * const app = new Application()
 * app.set('http.trustProxy', true)
 * app.get('exposeErrors')
 *
 * createServer(await app.listener()).listen(3000)
 * ```
 */
export default class Application extends Store<Configuration, 'config'> {
  /**
   * Environment the application runs in, read from `NODE_ENV`.
   *
   * Defaults to `'development'` when `NODE_ENV` is not set.
   */
  readonly env: string

  /**
   * Middleware in the order it was added, run for every request.
   */
  readonly #middleware: Middleware[] = []

  /**
   * Routes added with `map()`.
   */
  readonly #routes = new Routes()

  /**
   * Hooks in the order they were added, by event.
   */
  readonly #hooks: { [E in keyof ApplicationHooks]: ApplicationHooks[E][] } = {
    boot: [],
    error: [],
  }

  /**
   * Create an application for the current environment, with default configuration.
   *
   * `exposeErrors` is enabled in the `development` and `test` environments.
   */
  constructor() {
    const env = process.env.NODE_ENV ?? 'development'
    super({
      exposeErrors: env === 'development' || env === 'test',
      'http.tldLength': 1,
      'http.trustProxy': false,
      'http.etag': true,
      'http.urlencoded.maxSize': 4 * 1024 * 1024,
      'http.urlencoded.maxParams': 4096,
      'http.urlencoded.maxDepth': 32,
      'http.body.maxSize': 1024 * 1024,
      'http.body.maxFileSize': 100 * 1024 * 1024,
      'http.body.maxFiles': 20,
      'http.body.maxMultipartSize': 110 * 1024 * 1024,
      'views.paths': ['views'],
      'views.layout': false,
      'views.cache': env !== 'development',
    })
    this.env = env
  }

  /**
   * Add middleware to run for every request, after the middleware added before it.
   *
   * ```ts
   * app.use(async (ctx, next) => {
   *   console.time('request')
   *   await next()
   *   console.timeEnd('request')
   * })
   * ```
   *
   * @throws {TypeError} When a middleware is not a function.
   * @throws {Error} When the application is locked, which it is after boot. `boot` hooks can
   * still add middleware.
   */
  use(...middleware: Middleware[]): this {
    if (this.locked) {
      throw new Error("Middleware can't be added once the application is locked")
    }
    for (const handler of middleware) {
      if (typeof handler !== 'function') {
        throw new TypeError(`Middleware must be a function, got ${typeof handler}`)
      }
    }
    this.#middleware.push(...middleware)
    return this
  }

  /**
   * Add routes under a path prefix, from a router or a function that adds them to a new one.
   *
   * Routes run after all middleware added with `use()`, also middleware added later, and only if
   * every middleware calls `next()`. A path without a route becomes a 404 error, and one without
   * a route for the method a 405 error.
   *
   * ```ts
   * app.map('/', (routes) => {
   *   routes.get('/users/:id', (ctx) => {
   *     ctx.response.body = `User ${ctx.params.id}`
   *   })
   * })
   * app.map('/admin', adminRoutes)
   * ```
   *
   * @throws {TypeError} When `routes` is neither a router nor a function.
   * @throws {Error} When the prefix is invalid or ends with a wildcard, a parameter name
   * conflicts with an existing prefix, or the application is locked, which it is after boot.
   * `boot` hooks can still add routes.
   * @see Routes.map
   */
  map<Prefix extends string>(
    prefix: Prefix,
    routes: Routes<Params> | ((routes: Routes<RouteParams<Prefix>>) => void),
  ): this {
    if (this.locked) throw new Error("Routes can't be added once the application is locked")
    this.#routes.map(prefix, routes as Routes<Params>)
    return this
  }

  /**
   * Render a template in `views.paths` to text, such as for an email. Use `ctx.render()` to send
   * one as a response.
   *
   * ```ts
   * app.render('mail/welcome', { user }, { layout: false }) // views/mail/welcome.ejs
   * ```
   *
   * @throws {Error} When the template doesn't exist, or its code throws.
   * @see Ejs for what templates can do.
   */
  render(name: string, locals?: object, options?: RenderOptions): string {
    return this.#views.render(name, locals, options)
  }

  /**
   * Template engine with the current configuration, which can change until the app is locked.
   */
  get #views(): Ejs {
    if (this.#viewsCache) return this.#viewsCache
    const views = new Ejs({
      paths: this.get('views.paths'),
      layout: this.get('views.layout'),
      cache: this.get('views.cache'),
    })
    if (this.locked) this.#viewsCache = views
    return views
  }
  #viewsCache?: Ejs

  /**
   * Add a hook for an event, after the hooks added before it.
   *
   * `boot` hooks prepare the application, such as by connecting to a database. They run one at
   * a time and may be async. If one fails, the rest are skipped and `boot()` rejects.
   *
   * `error` hooks are for reporting. They can't change the response, and it doesn't wait for
   * them. Without any, errors other than client errors (4xx) are written to `console.error`.
   *
   * ```ts
   * app.on('boot', async (app) => {
   *   app.set(database, await connect(app.get(databaseUrl)))
   * })
   * app.on('error', (error, ctx) => {
   *   logger.error({ error, path: ctx?.request.pathname })
   * })
   * ```
   *
   * @throws {TypeError} When the event is unknown or the hook is not a function.
   * @throws {Error} When adding a `boot` hook after boot has started, since it would never run.
   */
  on<E extends keyof ApplicationHooks>(event: E, hook: ApplicationHooks[E]): this {
    if (!Object.hasOwn(this.#hooks, event)) throw new TypeError(`Unknown event "${event}"`)
    if (typeof hook !== 'function') {
      throw new TypeError(`Hook must be a function, got ${typeof hook}`)
    }
    if (event === 'boot' && this.#booted) {
      throw new Error('Boot hooks must be added before the application boots')
    }
    this.#hooks[event].push(hook)
    return this
  }

  /**
   * Pass an error to the `error` hooks. Without any, errors other than client errors (4xx) are
   * written to `console.error`.
   *
   * Errors that middleware doesn't catch are reported for you. Use this for errors you catch
   * yourself, and for errors outside a request, such as in a scheduled job.
   *
   * ```ts
   * app.use(async (ctx, next) => {
   *   try {
   *     await next()
   *   } catch (error) {
   *     ctx.app.report(error, ctx)
   *     ctx.response.status = 500
   *     ctx.response.body = renderErrorPage(error)
   *   }
   * })
   * ```
   *
   * It never throws and doesn't wait for the hooks. Errors in the hooks themselves are written
   * to `console.error`.
   */
  report(error: unknown, ctx?: Context): void {
    if (this.#hooks.error.length === 0) {
      if (!(error instanceof HttpError) || error.status >= 500) console.error(error)
      return
    }

    for (const hook of this.#hooks.error) {
      // Being async turns synchronous errors into rejections.
      const call = async () => hook(error, ctx)
      call().catch((hookError) => console.error(hookError))
    }
  }

  /**
   * Run the `boot` hooks, then lock configuration, middleware and routes against changes.
   *
   * Hooks run only once: later calls return the result of the first. `listener()` boots the
   * application for you, so call this only to boot without handling requests, such as in a
   * script or a worker.
   *
   * Rejects with the error of the first hook that fails, or with a `RangeError` when a limit or
   * secret in the configuration is invalid.
   */
  boot(): Promise<void> {
    this.#booted ??= (async () => {
      for (const hook of this.#hooks.boot) await hook(this)
      this.#checkLimits()
      this.#checkSecret()
      this.#routes.lock()
      this.lock()
    })()
    return this.#booted
  }
  #booted?: Promise<void>

  /**
   * Refuse limits such as `NaN`, which every size is within.
   */
  #checkLimits(): void {
    for (const key of LIMITS) {
      const value = this.get(key)
      if (value !== Number.POSITIVE_INFINITY && !(Number.isInteger(value) && value >= 0)) {
        throw new RangeError(
          `Configuration "${key}" must be a non-negative integer or Infinity, got ${value}`,
        )
      }
    }
  }

  /**
   * Refuse secrets that are too short, or missing because an environment variable isn't set.
   */
  #checkSecret(): void {
    if (!this.has('http.cookies.secret')) return
    const secrets = [this.get('http.cookies.secret')].flat()
    const valid = (secret: unknown) =>
      typeof secret === 'string' && secret.length >= MIN_SECRET_LENGTH
    if (secrets.length === 0 || !secrets.every(valid)) {
      throw new RangeError(
        `Configuration "http.cookies.secret" must be at least ${MIN_SECRET_LENGTH} characters, or a list of such secrets`,
      )
    }
  }

  /**
   * Boot the application and create a function that handles requests with it, for use with
   * Node's HTTP or HTTPS server. Creating and starting the server is up to you.
   *
   * Node's HTTP/2 server is not supported. To serve clients over HTTP/2, put a proxy in front
   * that handles it and forwards requests over HTTP/1.1.
   *
   * ```ts
   * import { createServer } from 'node:http'
   *
   * createServer(await app.listener()).listen(3000)
   * ```
   *
   * Urlencoded, multipart and JSON bodies are parsed before any middleware runs. If that
   * fails, or the host is invalid, no middleware runs, and the error is handled like one thrown by middleware.
   *
   * A request that passes all middleware without matching a route becomes a 404 error, so
   * middleware that handles a request must not call `next()`.
   *
   * The response is sent once all middleware has run. An error thrown by middleware is passed
   * to the `error` hooks and becomes an error response, see `HttpError`. To send your own error
   * responses, catch errors in the first middleware and pass them to `report()`.
   *
   * Rejects when `boot()` does.
   */
  async listener(): Promise<RequestListener> {
    await this.boot()
    const run = compose(this.#middleware)
    return (req, res) => {
      void this.#handle(run, req, res)
    }
  }

  /**
   * Handle a single request. Never rejects, since nothing would catch it.
   */
  async #handle(
    run: ReturnType<typeof compose>,
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<void> {
    // Looked up on first use, since middleware can change the method before that.
    let resolved: Resolved | undefined
    const resolve = () => {
      resolved ??= this.#routes.resolve(ctx.request.method, ctx.request.pathname)
      return resolved
    }
    const ctx: Context = new Context(this, req, res, resolve)
    try {
      if (!isValidHost(ctx.request.host)) throw new HttpError(400, 'Invalid host')
      ctx.request.body = await parseBody(ctx.request, {
        maxSize: this.get('http.body.maxSize'),
        maxParams: this.get('http.urlencoded.maxParams'),
        maxDepth: this.get('http.urlencoded.maxDepth'),
        maxFileSize: this.get('http.body.maxFileSize'),
        maxFiles: this.get('http.body.maxFiles'),
        maxMultipartSize: this.get('http.body.maxMultipartSize'),
        onFiles: (remove) => {
          const cleanup = () => remove().catch((error) => this.report(error, ctx))
          if (res.destroyed) {
            cleanup()
          } else {
            res.once('close', cleanup)
          }
        },
      })
      await run(ctx, async () => {
        await resolve().handler(ctx)
      })
      await this.#send(ctx)
    } catch (error) {
      this.report(error, ctx)
      try {
        await this.#sendError(ctx, error)
      } catch (sendError) {
        // The error response failed too, for example because of an invalid header.
        this.report(sendError, ctx)
        res.destroy()
      }
    }
  }

  /**
   * Send the status, headers and body of a response, or a 304 if the client already has it.
   *
   * Does nothing if the headers have already been sent, since a middleware then has taken over
   * the raw response, or if the client has disconnected.
   *
   * Rejects when the body is a stream that fails, unless it is because the client disconnected.
   */
  async #send(ctx: Context): Promise<void> {
    const { raw, body } = ctx.response
    if (raw.headersSent || raw.destroyed) return

    this.#setCacheHeaders(ctx)
    if (ctx.fresh) {
      ctx.response.status = 304
      // These describe the body that is left out.
      raw.removeHeader('content-type')
      raw.removeHeader('content-length')
    }
    const { status } = ctx.response

    // These never have a body. Any `content-length` is left alone, since it can describe the
    // body that a 304 or HEAD response leaves out.
    const bodyless = status === 204 || status === 304
    const head = raw.req.method === 'HEAD'

    if (typeof body === 'string' && !bodyless && !raw.hasHeader('content-type')) {
      // Without a type, browsers guess, and could run text from users as HTML.
      raw.setHeader('content-type', 'text/plain; charset=utf-8')
    }

    if (body instanceof Readable) {
      if (!bodyless && !head) await this.#writeStream(raw, body)
      if (!raw.destroyed) raw.end()
      return
    }

    if (!bodyless && !(head && body === null)) {
      raw.setHeader('content-length', body === null ? 0 : Buffer.byteLength(body))
    }
    raw.end(body)
  }

  /**
   * Set the `cache-control` and `etag` headers, unless middleware already has.
   */
  #setCacheHeaders({ request, response }: Context): void {
    if (!response.has('cache-control') && !response.has('expires')) {
      // Without this, a shared cache could store a page for one user and send it to others.
      response.set('cache-control', 'private, no-cache')
    }

    const { body } = response
    if (!this.get('http.etag') || body === null || body instanceof Readable) return
    if (request.method !== 'GET' && request.method !== 'HEAD') return
    if (response.status !== 200 || response.has('etag')) return
    if (/\bno-store\b/i.test(String(response.get('cache-control')))) return
    response.set('etag', createEtag(body))
  }

  /**
   * Send an error in place of the response that was being prepared, as plain text.
   *
   * Headers that describe the original response are removed, and others are kept. If some of it has
   * already been sent, the connection is closed instead, so the client can tell it is incomplete.
   */
  async #sendError(ctx: Context, error: unknown): Promise<void> {
    const { response } = ctx
    const { raw } = response
    if (raw.headersSent) {
      if (!raw.writableEnded) raw.destroy()
      return
    }

    for (const name of REPLACED_HEADERS) raw.removeHeader(name)
    response.set('content-type', 'text/plain; charset=utf-8')

    if (error instanceof HttpError) {
      for (const [name, value] of Object.entries(error.headers)) response.set(name, value)
    }

    response.status = error instanceof HttpError ? error.status : 500
    response.body = this.#errorText(error, response.status)
    await this.#send(ctx)
  }

  /**
   * Text to show the client for an error.
   */
  #errorText(error: unknown, status: number): string {
    if (this.get('exposeErrors')) {
      return error instanceof Error ? (error.stack ?? String(error)) : inspect(error)
    }
    if (error instanceof HttpError && error.expose) return error.message
    return STATUS_CODES[status] ?? 'Error'
  }

  /**
   * Write a stream to the response, without ending it.
   *
   * Unlike `pipe()`, this turns every failure into a rejection, including chunks of the wrong
   * type. Headers are sent with the first chunk, so a stream that fails before that, such as for
   * a missing file, can still become an error response.
   */
  async #writeStream(raw: ServerResponse, stream: Readable): Promise<void> {
    try {
      for await (const chunk of stream) {
        if (raw.destroyed) return
        if (!raw.write(chunk)) await this.#drained(raw)
      }
    } catch (error) {
      // The stream is destroyed when the client disconnects, which is not a failure.
      if (!raw.destroyed) throw error
    }
  }

  /**
   * Wait until more can be written, or until the response closes.
   */
  #drained(raw: ServerResponse): Promise<void> {
    return new Promise((resolve) => {
      const done = () => {
        raw.off('drain', done)
        raw.off('close', done)
        resolve()
      }
      raw.on('drain', done)
      raw.on('close', done)
    })
  }
}
