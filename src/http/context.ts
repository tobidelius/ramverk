import type { IncomingMessage, ServerResponse } from 'node:http'
import { extname } from 'node:path'
import type Application from '../application.js'
import type { RenderOptions } from '../ejs.js'
import { isFresh } from './cache.js'
import Cookies from './cookies.js'
import MEDIA_TYPES from './media-types.js'
import Request from './request.js'
import Response from './response.js'
import type { Params, Route } from '../router/match.js'
import type { Resolved } from '../router/routes.js'
import Store, { createKey, type StoreKey } from '../store.js'

const REDIRECTS = [301, 302, 303, 307, 308] as const

/**
 * Status codes that `ctx.redirect()` can use.
 */
export type RedirectStatus = (typeof REDIRECTS)[number]

/**
 * Settings for `ctx.redirect()`.
 */
export interface RedirectOptions {
  /**
   * Status code of the response. Defaults to 302.
   */
  status?: RedirectStatus

  /**
   * Whether the URL can be on another host. Defaults to false. Don't set it for URLs that come
   * from the client.
   */
  external?: boolean
}

/**
 * Base for parsing relative URLs. The domain is reserved, so it never belongs to a real site.
 */
const RELATIVE = 'http://relative.invalid'

/**
 * State shared by middleware while handling a request, read and written with `ctx.get()` and
 * `ctx.set()`.
 *
 * Packages and applications add their own keys through module augmentation.
 *
 * ```ts
 * declare module 'ramverk' {
 *   interface State {
 *     user: User
 *   }
 * }
 *
 * ctx.set('user', await authenticate(ctx.request))
 * ctx.get('user') // User
 * ```
 *
 * @see state for typed keys that do not need augmentation.
 */
// biome-ignore lint/suspicious/noEmptyInterface: filled by declaration merging in apps.
export interface State {}

/**
 * Typed key for request state, read and written with `ctx.get()` and `ctx.set()`.
 *
 * @see state to create one.
 */
export type StateKey<T> = StoreKey<T, 'state'>

/**
 * Create a typed key for request state.
 *
 * Use it instead of augmenting `State` when the key should stay private to a module or
 * package. Give `init` to make the key always readable: it is called once per request, the
 * first time the key is read before being set, so every request gets its own value. Without
 * it, reading the key before it has been set throws.
 *
 * ```ts
 * export const user = state<User>('user')
 * export const flash = state('flash', () => [] as string[])
 *
 * ctx.set(user, await authenticate(ctx.request))
 * ctx.get(flash).push('Saved') // a new array for each request
 * ```
 */
export function state<T>(name: string, init?: () => T): StateKey<T> {
  return createKey(name, init)
}

/**
 * Everything about the request being handled, passed to every middleware.
 *
 * Holds the app, the request, the response, cookies and request state. State is read and written on
 * the context itself with `get()`, `set()` and `has()`, and lives as long as the request.
 *
 * ```ts
 * app.use(async (ctx, next) => {
 *   ctx.set(startedAt, performance.now())
 *   await next()
 *   ctx.response.set('x-path', ctx.request.pathname)
 * })
 * ```
 *
 * `P` types {@link Context.params}. Routes set it from their pattern, so handlers rarely name
 * it themselves.
 */
export default class Context<P extends Params = Params> extends Store<State, 'state'> {
  /**
   * Application that handles the request, for its config and other app-wide services.
   *
   * ```ts
   * const pageSize = ctx.app.get(pageSizeKey)
   * ```
   */
  readonly app: Application

  /**
   * Incoming request, interpreted with the app's `http.*` config.
   */
  readonly request: Request

  /**
   * Outgoing response.
   */
  readonly response: Response

  /**
   * Cookies from the request, and changes to send with the response.
   *
   * ```ts
   * ctx.cookies.set('theme', 'dark')
   * ctx.cookies.get('theme') // 'dark'
   * ```
   */
  readonly cookies: Cookies

  /**
   * Look up the route. It gives the same result each time, which is also what the app runs.
   */
  readonly #resolve: () => Resolved

  /**
   * Create the context for a request that `app` handles.
   *
   * @internal
   */
  constructor(
    app: Application,
    req: IncomingMessage,
    res: ServerResponse,
    resolve: () => Resolved,
  ) {
    super()
    this.app = app
    this.#resolve = resolve
    this.request = new Request(req, {
      tldLength: app.get('http.tldLength'),
      trustProxy: app.get('http.trustProxy'),
      urlencoded: {
        maxSize: app.get('http.urlencoded.maxSize'),
        maxParams: app.get('http.urlencoded.maxParams'),
        maxDepth: app.get('http.urlencoded.maxDepth'),
      },
    })
    this.response = new Response(res)
    this.cookies = new Cookies(this.request, this.response, () =>
      [app.get('http.cookies.secret')].flat(),
    )
  }

  /**
   * Route that the request matches, or undefined if it ends in a 404 or 405 error, unless
   * middleware answers first.
   *
   * Don't skip a login check when it is undefined, since that reveals which pages exist.
   *
   * The route is looked up the first time `route` or `params` is used, and is then the one that
   * runs. Middleware that changes the method or path must therefore come before.
   *
   * ```ts
   * ctx.route?.pattern // '/users/:id'
   * ctx.route?.method // 'GET'
   * ```
   */
  get route(): Route | undefined {
    return this.#resolve().route
  }

  /**
   * Decoded values of the parameters in the route, by name. Without a route for the path, it only
   * has those in the prefix of the group that the path belongs to.
   *
   * They come from the client and can contain anything, `/` and `..` included, so don't use them
   * as file paths unchecked.
   *
   * ```ts
   * routes.get('/users/:id', (ctx) => {
   *   ctx.params.id // '42' for /users/42
   * })
   * ```
   */
  get params(): P {
    return this.#resolve().params as P
  }

  /**
   * Whether the client already has the current version of the response, so there is no need to
   * create the body. Set `etag` or `last-modified` first.
   *
   * Return when it is true, and the app sends an empty 304 response. Always false for other
   * methods than GET and HEAD.
   *
   * ```ts
   * ctx.response.set('etag', `"${post.id}-${post.version}"`)
   * if (ctx.fresh) return
   * ctx.response.body = await render(post)
   * ```
   */
  get fresh(): boolean {
    return isFresh(this.request, this.response)
  }

  /**
   * Render a template in `views.paths` and use it as body. The template can also use `ctx`.
   *
   * It is sent as HTML, unless the name has another file extension: `feed.xml` is the file
   * `feed.xml.ejs` and is sent as XML.
   *
   * ```ts
   * ctx.render('posts/show', { post }) // views/posts/show.ejs
   * ctx.render('posts/list', { posts }, { layout: false })
   * ```
   *
   * @throws {Error} When the template doesn't exist, or its code throws.
   */
  render(name: string, locals?: object, options?: RenderOptions): void {
    const body = this.app.render(name, { ctx: this, ...locals }, options)
    const extension = extname(name).slice(1)
    const type = Object.hasOwn(MEDIA_TYPES, extension) ? MEDIA_TYPES[extension] : undefined
    this.response.set('content-type', type ?? 'text/html; charset=utf-8')
    this.response.body = body
  }

  /**
   * Send the client to another URL, instead of a body. Return afterwards, since the rest of the
   * middleware still runs otherwise.
   *
   * The status is 302 by default, which is temporary. Use 303 to always continue with GET, 301
   * or 308 for a permanent move, and 307 or 308 to keep the method and body.
   *
   * URLs on another host than the request's are refused, subdomains included, so a URL from the
   * client can't lead to another site. Set `external` to allow them. The port can differ.
   *
   * ```ts
   * ctx.redirect('/login')
   * ctx.redirect(`/posts/${post.id}`, 303)
   * ctx.redirect('https://example.com/', { external: true, status: 301 })
   * ```
   *
   * @throws {RangeError} If the status is not a redirect.
   * @throws {Error} If the URL is on another host and `external` is not set.
   */
  redirect(location: string | URL, options: RedirectStatus | RedirectOptions = {}): void {
    const { status = 302, external = false } =
      typeof options === 'number' ? { status: options } : options
    if (!REDIRECTS.includes(status)) {
      throw new RangeError(`Redirect status must be ${REDIRECTS.join(', ')}, got ${status}`)
    }

    // Headers can't contain other characters. Existing percent-encoding is kept.
    const encoded = String(location).replace(/[^\x21-\x7e]+/g, encodeURIComponent)
    if (!external && !isInternal(encoded, this.request.hostname)) {
      throw new Error(`Redirect to "${encoded}" leaves the site, set "external" to allow it`)
    }

    this.response.set('location', encoded).remove('content-type')
    this.response.status = status
    this.response.body = null
  }
}

/**
 * Whether a URL is relative or on the given host, whatever the port, once a browser has parsed it.
 */
function isInternal(location: string, hostname: string): boolean {
  // Parsed without a base first, since `http:example.com` is only relative on some pages.
  const target = URL.parse(location) ?? URL.parse(location, RELATIVE)
  if (!target) return false
  if (target.origin === RELATIVE) return true
  if (target.protocol !== 'http:' && target.protocol !== 'https:') return false
  return target.hostname === URL.parse(`http://${hostname}`)?.hostname
}
