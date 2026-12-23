import type Context from './http/context.js'
import type { Params, ParamsOf } from './router/match.js'

/**
 * Runs the rest of the middleware, and resolves when all of it has finished.
 */
export type Next = () => Promise<void>

/**
 * Function that takes part in handling a request.
 *
 * Code before `await next()` runs on the way in, and code after it on the way out. Leave out
 * `next()` to stop later middleware from running. The return value is ignored, but promises
 * are awaited.
 *
 * ```ts
 * const timer: Middleware = async (ctx, next) => {
 *   const start = performance.now()
 *   await next()
 *   ctx.response.set('x-response-time', `${performance.now() - start}ms`)
 * }
 * ```
 *
 * Middleware for a route can type its params with the route's pattern, or with the params
 * themselves:
 *
 * ```ts
 * const loadUser: Middleware<'/users/:id'> = async (ctx, next) => {
 *   ctx.set(user, await User.find(ctx.params.id))
 *   await next()
 * }
 * ```
 */
export type Middleware<P extends string | Params = Params> = (
  ctx: Context<ParamsOf<P>>,
  next: Next,
) => unknown

/**
 * Combine middleware into a single function that runs them in order.
 *
 * The result is middleware too, so it can be nested in another chain. Middleware added to the
 * array later is included.
 *
 * ```ts
 * const run = compose([logger, router])
 * await run(ctx)
 * ```
 *
 * The returned function rejects if a middleware throws or calls `next()` more than once.
 */
export default function compose(
  middleware: readonly Middleware[],
): (ctx: Context, next?: Next) => Promise<void> {
  return (ctx, next) => {
    let current = -1

    // Being async turns synchronous errors into rejections, so `next()` never throws directly.
    async function dispatch(index: number): Promise<void> {
      if (index <= current) throw new Error('next() called multiple times')
      current = index

      const handler = middleware[index]
      if (handler) {
        await handler(ctx, () => dispatch(index + 1))
      } else {
        await next?.()
      }
    }

    return dispatch(0)
  }
}
