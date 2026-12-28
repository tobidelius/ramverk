import compose, { type Middleware, type Next } from '../compose.js'
import type Context from '../http/context.js'
import HttpError from '../http/error.js'
import { combine, type Handler, type Handlers } from './handler.js'
import type { JoinParams, Match, Params, Route } from './match.js'
import Node, { type Closest } from './node.js'
import { decode, parse, type Segment, split } from './path.js'

/**
 * What to run for a request, whether or not there is a route.
 *
 * @internal
 */
export interface Resolved {
  handler: Handler
  route: Route | undefined
  params: Params
}

/**
 * Route table that finds the handler for a method and path.
 *
 * Routes are stored in a trie, so finding one takes time in the length of the path, not in the
 * number of routes. Patterns support three kinds of segments:
 *
 * - `users` matches that exact text.
 * - `:id` matches any single segment and captures it.
 * - `*path` matches the rest of the path, one or more segments, and captures it. It must come
 *   last.
 *
 * When several routes match, static segments win over parameters, and parameters over
 * wildcards.
 *
 * ```ts
 * const routes = new Routes()
 *   .use(session)
 *   .get('/users/:id', showUser)
 *   .post('/users', auth, createUser)
 *   .get('/files/*path', serveFile)
 *   .map('/admin', adminRoutes)
 *
 * routes.find('GET', '/users/42')
 * // { handler: showUser, params: { id: '42' }, methods: ['GET', 'HEAD'],
 * //   route: { method: 'GET', pattern: '/users/:id' } }
 * ```
 *
 * Handlers get `ctx.params` typed from their pattern, together with the params of the
 * prefixes the router is mapped under. `Inherited` holds those prefix params. Routers made by
 * passing a function to {@link Routes.map} get it on their own; a router created apart from
 * its prefix can name it:
 *
 * ```ts
 * const repos = new Routes<RouteParams<'/orgs/:org'>>()
 *   .get('/repos/:repo', (ctx) => ctx.params.org + ctx.params.repo)
 *
 * app.map('/orgs/:org', repos)
 * ```
 */
export default class Routes<Inherited extends Params = Record<never, never>> {
  /**
   * Node for the path `/`, where every route starts.
   */
  #root = new Node()

  /**
   * Add middleware that runs for every request to this router.
   *
   * It runs before a route's own middleware and endpoint, also for routes added before it and
   * routes of routers mounted with {@link Routes.map}. Several can be passed at once, and calls
   * can be chained.
   *
   * It also runs when no route matches, if this is the router with the longest prefix that
   * matches the path. `next()` then throws the 404 or 405 error, so middleware can answer
   * instead, such as to CORS preflights. `ctx.params` only has the parameters of the prefix.
   *
   * ```ts
   * routes
   *   .use(session)
   *   .get('/me', showProfile)
   * ```
   *
   * @throws {TypeError} When an argument is not a function.
   * @throws {Error} When the app has booted.
   */
  use(...middleware: ((ctx: Context<Inherited>, next: Next) => unknown)[]): this {
    this.#assertWritable()
    for (const handler of middleware) {
      if (typeof handler !== 'function') {
        throw new TypeError(`Middleware must be a function, got ${typeof handler}`)
      }
    }

    this.#root.middleware.push(...(middleware as Middleware[]))
    return this
  }

  /**
   * Mount another router under a path prefix.
   *
   * The router's routes match below the prefix, and its `/` route matches the prefix itself.
   * The mount is live: routes and middleware added to the router later, before the app boots,
   * are included. Its middleware runs only for its own routes, after the middleware of this
   * router. The prefix can have parameters, which are captured like in any route. If a route in
   * the mounted router uses the same name, the route's value is used.
   *
   * When a route of this router and a mounted one both match, this router's route wins, unless
   * it ends with a wildcard. The same router can be mounted at several prefixes.
   *
   * ```ts
   * const admin = new Routes().use(auth).get('/users', listUsers)
   * const routes = new Routes().map('/admin', admin)
   * // GET /admin/users runs auth, then listUsers
   * ```
   *
   * Instead of a router, pass a function. It gets a new router to add routes to, which is then
   * mounted. The function is called once, right away. Middleware added to that router with
   * {@link Routes.use} runs only for its routes, which makes it handy for groups:
   *
   * ```ts
   * routes.map('/admin', (admin) => {
   *   admin.use(auth)
   *   admin.get('/users', listUsers)
   * })
   * ```
   *
   * @throws {TypeError} When `routes` is neither a router nor a function.
   * @throws {Error} When the prefix is invalid or ends with a wildcard, a parameter name
   * conflicts with an existing route, `routes` contains this router, or the app has booted.
   */
  map<Prefix extends string>(
    prefix: Prefix,
    routes: Routes<Params> | ((routes: Routes<JoinParams<Inherited, Prefix>>) => void),
  ): this {
    this.#assertWritable()
    if (typeof routes === 'function') {
      const callback = routes
      const nested = new Routes<JoinParams<Inherited, Prefix>>()
      callback(nested)
      routes = nested as Routes<Params>
    }
    if (!(routes instanceof Routes)) {
      throw new TypeError('Only a Routes instance or a function can be mapped')
    }

    const segments = parse(prefix)
    if (segments.at(-1)?.type === 'wildcard') {
      throw new Error(`Prefix "${prefix}" cannot end with a wildcard`)
    }

    const node = this.#node(prefix, segments)
    if (routes.#root.reaches(node)) {
      throw new Error(`Cannot map "${prefix}" to a router that contains this router`)
    }
    if (!node.mounts.includes(routes.#root)) node.mounts.push(routes.#root)

    return this
  }

  /**
   * Add handlers for GET requests to a path pattern. They also get HEAD requests, unless the
   * path has its own HEAD handlers.
   *
   * @throws See {@link Routes.add}.
   */
  get<Pattern extends string>(
    pattern: Pattern,
    ...handlers: Handlers<JoinParams<Inherited, Pattern>>
  ): this {
    return this.add('GET', pattern, ...handlers)
  }

  /**
   * Add handlers for POST requests to a path pattern.
   *
   * @throws See {@link Routes.add}.
   */
  post<Pattern extends string>(
    pattern: Pattern,
    ...handlers: Handlers<JoinParams<Inherited, Pattern>>
  ): this {
    return this.add('POST', pattern, ...handlers)
  }

  /**
   * Add handlers for PUT requests to a path pattern.
   *
   * @throws See {@link Routes.add}.
   */
  put<Pattern extends string>(
    pattern: Pattern,
    ...handlers: Handlers<JoinParams<Inherited, Pattern>>
  ): this {
    return this.add('PUT', pattern, ...handlers)
  }

  /**
   * Add handlers for PATCH requests to a path pattern.
   *
   * @throws See {@link Routes.add}.
   */
  patch<Pattern extends string>(
    pattern: Pattern,
    ...handlers: Handlers<JoinParams<Inherited, Pattern>>
  ): this {
    return this.add('PATCH', pattern, ...handlers)
  }

  /**
   * Add handlers for DELETE requests to a path pattern.
   *
   * @throws See {@link Routes.add}.
   */
  delete<Pattern extends string>(
    pattern: Pattern,
    ...handlers: Handlers<JoinParams<Inherited, Pattern>>
  ): this {
    return this.add('DELETE', pattern, ...handlers)
  }

  /**
   * Add handlers for HEAD requests to a path pattern.
   *
   * @throws See {@link Routes.add}.
   */
  head<Pattern extends string>(
    pattern: Pattern,
    ...handlers: Handlers<JoinParams<Inherited, Pattern>>
  ): this {
    return this.add('HEAD', pattern, ...handlers)
  }

  /**
   * Add handlers for OPTIONS requests to a path pattern.
   *
   * @throws See {@link Routes.add}.
   */
  options<Pattern extends string>(
    pattern: Pattern,
    ...handlers: Handlers<JoinParams<Inherited, Pattern>>
  ): this {
    return this.add('OPTIONS', pattern, ...handlers)
  }

  /**
   * Add handlers for a method and path pattern.
   *
   * Pass any number of middleware followed by the endpoint. They run in order, and the endpoint
   * runs only when every middleware before it calls `next()`. Use this method for methods
   * without a shortcut, like `PROPFIND`. The method is case-insensitive.
   *
   * ```ts
   * routes.add('PROPFIND', '/dav/*path', listProperties)
   * ```
   *
   * @throws {TypeError} When no handler is given or one is not a function.
   * @throws {Error} When the pattern is invalid, the route already exists, or a parameter or
   * wildcard has a different name than an existing route uses at the same position, or the app
   * has booted.
   */
  add<Pattern extends string>(
    method: string,
    pattern: Pattern,
    ...handlers: Handlers<JoinParams<Inherited, Pattern>>
  ): this {
    this.#assertWritable()
    const handler = combine(handlers as Handlers)
    const node = this.#node(pattern, parse(pattern))

    const verb = method.toUpperCase()
    if (node.handlers.has(verb)) throw new Error(`Route ${verb} "${pattern}" is already added`)
    node.handlers.set(verb, handler)

    return this
  }

  /**
   * Find the route for a method and path.
   *
   * Pass only the pathname, without a query string. A HEAD request can use a GET route. Segments are percent-decoded before they
   * are matched. Routes without a handler for the method are skipped, so a later route for the
   * same path, in this router or a mounted one, can still match.
   *
   * Returns `null` when no route matches the path. When routes match the path but none has the
   * method, the match has no handler and lists the methods of all of them. The handler includes
   * the middleware added with {@link Routes.use}, of this router and of every mounted router
   * along the way.
   */
  find(method: string, path: string): Match | null {
    // The target of `OPTIONS *` is the server and not a path, so parameters must not match it.
    if (!path.startsWith('/')) return null

    const verb = method.toUpperCase()
    const segments = split(path).map(decode)
    const params: Params = Object.create(null)

    const found = this.#root.match(
      segments,
      0,
      params,
      (node) => handlerFor(node, verb) !== undefined,
    )
    if (found) {
      const { node, layers, pattern } = found
      const handler = handlerFor(node, verb) as Handler
      return {
        handler: wrap(handler, layers),
        route: { method: node.handlers.has(verb) ? verb : 'GET', pattern: pattern || '/' },
        params,
        methods: methodsOf(node),
      }
    }

    // Refusing every route makes the search visit all of them, to collect their methods.
    const methods = new Set<string>()
    this.#root.match(segments, 0, Object.create(null), (node) => {
      for (const name of methodsOf(node)) methods.add(name)
      return false
    })
    if (methods.size === 0) return null

    return {
      handler: undefined,
      route: undefined,
      params: Object.create(null),
      methods: [...methods],
    }
  }

  /**
   * Get what to run for a method and path, whether or not there is a route.
   *
   * Without one, the handler throws an `HttpError` with status 404, or 405 if there are routes
   * for other methods. It does so inside the middleware of the router the path belongs to.
   *
   * @internal
   */
  resolve(method: string, path: string): Resolved {
    const match = this.find(method, path)
    if (match?.handler) {
      return { handler: match.handler, route: match.route, params: match.params }
    }

    const fail = () => {
      if (!match) throw new HttpError(404)
      throw new HttpError(405, undefined, { headers: { allow: match.methods.join(', ') } })
    }
    const { layers, params } = this.#owner(path)
    const handler = wrap(fail, layers)
    return { handler, route: undefined, params }
  }

  /**
   * Find the router that a path without a route for the method belongs to: the one with a route
   * for another method, or else the one with the longest prefix.
   */
  #owner(path: string): Pick<Closest, 'layers' | 'params'> {
    if (!path.startsWith('/')) return { layers: [], params: Object.create(null) }

    const segments = split(path).map(decode)
    const params: Params = Object.create(null)
    const found = this.#root.match(segments, 0, params, () => true)
    return found ? { layers: found.layers, params } : this.#root.closest(segments, 0)
  }

  /**
   * Refuse changes from now on, also to every router mounted in this one. Called when the app
   * boots.
   *
   * @internal
   */
  lock(): void {
    this.#root.lock()
  }

  /**
   * Refuse changes once the app has booted.
   *
   * @throws {Error} When the router is locked.
   */
  #assertWritable(): void {
    if (this.#root.locked) throw new Error('Routes cannot be changed after the app has booted')
  }

  /**
   * Walk the trie along `segments`, creating the nodes that are missing.
   *
   * @throws {Error} When a parameter or wildcard has a different name than an existing route
   * uses at the same position.
   */
  #node(pattern: string, segments: Segment[]): Node {
    let node = this.#root
    for (const segment of segments) {
      node = node.child(segment)
      if (segment.type !== 'static' && node.name !== segment.name) {
        const prefix = segment.type === 'param' ? ':' : '*'
        throw new Error(
          `Route "${pattern}" uses "${prefix}${segment.name}" where another route uses ` +
            `"${prefix}${node.name}": use the same name for both`,
        )
      }
    }
    return node
  }
}

/**
 * Make the middleware of router roots, innermost first, run before a handler.
 */
function wrap(handler: Handler, layers: Node[]): Handler {
  if (layers.length === 0) return handler

  // One chain for all of them is faster than a chain for each.
  const chain: Middleware[] = []
  for (const layer of layers.toReversed()) chain.push(...layer.middleware)
  chain.push(handler)
  const run = compose(chain)
  return (ctx) => run(ctx)
}

/**
 * Get the handler for a method. GET handlers also answer HEAD, since a response to HEAD is the
 * same without its body.
 */
function handlerFor(node: Node, verb: string): Handler | undefined {
  return node.handlers.get(verb) ?? (verb === 'HEAD' ? node.handlers.get('GET') : undefined)
}

/**
 * Get the methods a node can answer.
 */
function methodsOf(node: Node): string[] {
  const methods = new Set(node.handlers.keys())
  if (methods.has('GET')) methods.add('HEAD')
  return [...methods]
}
