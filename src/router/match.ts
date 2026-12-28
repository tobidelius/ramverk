import type { Handler } from './handler.js'

/**
 * Values of the named segments in a matched path, keyed by name.
 *
 * For `/users/:id` and the path `/users/42`, this is `{ id: '42' }`.
 */
export type Params = Record<string, string>

/**
 * Params of a route pattern, with a key for each `:name` and `*name` in it.
 *
 * Routes infer this from their pattern, so it is only needed to type a handler that is
 * declared apart from its route. A pattern that isn't a literal type gives {@link Params}.
 *
 * ```ts
 * type ShowFile = RouteParams<'/users/:id/files/*path'>
 * // { id: string; path: string }
 * ```
 */
export type RouteParams<Pattern extends string> = string extends Pattern
  ? Params
  : Flatten<PatternParams<Pattern>>

/**
 * Params for a pattern, or the params themselves when they are given as an object type.
 *
 * Lets `Handler<'/users/:id'>` and `Handler<{ id: string }>` mean the same.
 */
export type ParamsOf<P extends string | Params> = P extends string ? RouteParams<P> : P

/**
 * Params of a route nested under a prefix: the params of the prefix, then its own.
 *
 * @internal
 */
export type JoinParams<Outer extends Params, Pattern extends string> = Flatten<
  Outer & RouteParams<Pattern>
>

/**
 * Params of each segment of a pattern, intersected.
 */
type PatternParams<Pattern extends string> = Pattern extends `${infer Head}/${infer Rest}`
  ? SegmentParams<Head> & PatternParams<Rest>
  : SegmentParams<Pattern>

/**
 * Param of one pattern segment: a key for `:name` and `*name`, nothing for static text.
 */
type SegmentParams<Segment extends string> = Segment extends `:${infer Name}` | `*${infer Name}`
  ? { [K in Name]: string }
  : Record<never, never>

/**
 * Merge the params of an intersection into one object type, so editors show `{ id: string }`.
 */
type Flatten<T> = { [K in keyof T & string]: string }

/**
 * Route that a request matched.
 */
export interface Route {
  /**
   * Method the route was added for, in uppercase. It is `GET` for a HEAD request that uses a GET
   * route.
   */
  readonly method: string

  /**
   * Pattern with all prefixes, such as `/users/:id`.
   */
  readonly pattern: string
}

/**
 * Result of finding a path in the routes.
 */
export interface Match {
  /**
   * Handler for the requested method, or `undefined` when the path exists but not for that
   * method. Answer with 405 Method Not Allowed in that case.
   */
  handler: Handler | undefined

  /**
   * Route the handler belongs to, or `undefined` when there is no handler.
   */
  route: Route | undefined

  /**
   * Decoded values of the route's parameters and wildcard. They come from the client and can
   * contain anything, `/` and `..` included, so don't use them as file paths unchecked.
   */
  params: Params

  /**
   * Methods the matched path has handlers for, for the `allow` header. Includes `HEAD`
   * when there is one for `GET`.
   */
  methods: string[]
}
