import compose, { type Middleware, type Next } from '../compose.js'
import type Context from '../http/context.js'
import type { Params, ParamsOf } from './match.js'

/**
 * Function that answers a request for a route.
 *
 * Unlike middleware it has no `next`: it is the end of the chain. The return value is ignored,
 * but promises are awaited.
 *
 * Inline handlers get their params typed from the route's pattern. A handler declared apart
 * from its route can type them with the pattern, or with the params themselves:
 *
 * ```ts
 * routes.get('/users/:id', (ctx) => ctx.params.id)
 *
 * const showUser: Handler<'/users/:id'> = async (ctx) => {
 *   ctx.response.body = await renderUser(ctx.params.id)
 * }
 * ```
 */
export type Handler<P extends string | Params = Params> = (ctx: Context<ParamsOf<P>>) => unknown

/**
 * Handlers for one route: any number of middleware, then the endpoint.
 *
 * ```ts
 * routes.get('/admin', auth, audit, showDashboard)
 * ```
 *
 * The function types are spelled out, rather than built from {@link Middleware} and
 * {@link Handler}, so that TypeScript compares handlers declared with a pattern by their
 * params, and accepts `Handler<'/users/:id'>` for the route `/users/:id`.
 */
export type Handlers<P extends Params = Params> = [
  ...((ctx: Context<P>, next: Next) => unknown)[],
  (ctx: Context<P>) => unknown,
]

/**
 * Combine a route's middleware and endpoint into a single handler.
 *
 * A lone endpoint is returned as it is. Otherwise the functions run in order, and the endpoint
 * runs only when every middleware before it calls `next()`.
 *
 * @throws {TypeError} When no handler is given or one is not a function.
 */
export function combine(handlers: Handlers): Handler {
  if (handlers.length === 0) throw new TypeError('A route needs at least one handler')
  for (const handler of handlers) {
    if (typeof handler !== 'function') {
      throw new TypeError(`Route handlers must be functions, got ${typeof handler}`)
    }
  }

  if (handlers.length === 1) return handlers[0] as Handler

  const run = compose(handlers as Middleware[])
  return (ctx) => run(ctx)
}
