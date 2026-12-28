import compose, { type Middleware } from '../compose.js'
import type { Handler } from './handler.js'
import type { Params } from './match.js'
import type { Segment } from './path.js'

/**
 * Decides whether a route that matches the path is the one to use, such as when it has a handler
 * for the request's method. Returning false makes the search go on with the next branch.
 *
 * @internal
 */
export type Accept = (node: Node) => boolean

/**
 * Where a path matched, and the middleware to run before its handlers.
 *
 * @internal
 */
export interface Found {
  /**
   * Node where the matched route ends.
   */
  node: Node

  /**
   * Router roots along the match that have middleware, innermost first.
   */
  layers: Node[]

  /**
   * Pattern of the route, from where the match started.
   */
  pattern: string
}

/**
 * Router whose prefix matches the start of a path, and the middleware to run for it.
 *
 * @internal
 */
export interface Closest {
  /**
   * Number of segments that the prefix matched.
   */
  depth: number

  /**
   * Router roots along the way that have middleware, innermost first.
   */
  layers: Node[]

  /**
   * Values of the parameters in the prefix.
   */
  params: Params
}

/**
 * One position in the route trie.
 *
 * Every route is a path from the root, one node per segment. The node where a route ends holds
 * its handlers.
 *
 * @internal
 */
export default class Node {
  /**
   * Pattern from the root of its router to this node, or an empty string for the root.
   */
  readonly path: string

  /**
   * Name of the parameter or wildcard this node captures, or an empty string for a static node.
   */
  readonly name: string

  /**
   * Handlers of the routes that end at this node, keyed by uppercase method.
   */
  readonly handlers = new Map<string, Handler>()

  /**
   * Children for static segments, keyed by the segment text.
   */
  readonly children = new Map<string, Node>()

  /**
   * Child for a parameter segment. A position can only have one, so all routes share its name.
   */
  param?: Node

  /**
   * Child for a wildcard segment. A position can only have one, so all routes share its name.
   */
  wildcard?: Node

  /**
   * Root nodes of routers mounted at this position, tried in the order they were mounted.
   */
  readonly mounts: Node[] = []

  /**
   * Middleware that runs before every route below this node. Only router roots have any.
   */
  readonly middleware: Middleware[] = []

  /**
   * Whether the app this node belongs to has booted, after which its router can no longer be
   * changed. Only checked on router roots.
   */
  locked = false

  /**
   * Create a node that captures a segment under `name`, or matches literally when it is empty.
   *
   * @internal
   */
  constructor(path = '', name = '') {
    this.path = path
    this.name = name
  }

  /**
   * Get the child for a segment, creating it when it does not exist yet.
   *
   * A parameter or wildcard child that already exists is returned even when its name differs.
   * The caller compares the names.
   */
  child(segment: Segment): Node {
    switch (segment.type) {
      case 'static': {
        let node = this.children.get(segment.value)
        if (!node) {
          node = new Node(`${this.path}/${segment.value}`)
          this.children.set(segment.value, node)
        }
        return node
      }
      case 'param':
        this.param ??= new Node(`${this.path}/:${segment.name}`, segment.name)
        return this.param
      case 'wildcard':
        this.wildcard ??= new Node(`${this.path}/*${segment.name}`, segment.name)
        return this.wildcard
    }
  }

  /**
   * Find the route matching `segments` from `index` on.
   *
   * At each node, static children are tried first, then the parameter, then mounted routers,
   * then the wildcard. When a branch leads nowhere, or ends at a route that `accept` refuses,
   * the next one is tried, so `/users/new` and `/users/:id/edit` can both match, and so can a
   * `GET` and a `POST` route for the same path in different routers. Captured values are written
   * to `params` only along the branch that matches.
   */
  match(
    segments: readonly string[],
    index: number,
    params: Params,
    accept: Accept,
  ): Found | undefined {
    const found = this.#match(segments, index, params, accept)
    if (found && this.middleware.length > 0) found.layers.push(this)
    return found
  }

  /**
   * Match without adding this node's middleware to the result.
   */
  #match(
    segments: readonly string[],
    index: number,
    params: Params,
    accept: Accept,
  ): Found | undefined {
    if (index === segments.length) {
      if (this.handlers.size > 0 && accept(this)) {
        return { node: this, layers: [], pattern: this.path }
      }
      return this.#matchMounts(segments, index, params, accept)
    }

    const segment = segments[index] as string

    const found = this.children.get(segment)?.match(segments, index + 1, params, accept)
    if (found) return found

    if (this.param) {
      const found = this.param.match(segments, index + 1, params, accept)
      if (found) {
        // Routers further in have already set theirs, and win when they use the same name.
        params[this.param.name] ??= segment
        return found
      }
    }

    const mounted = this.#matchMounts(segments, index, params, accept)
    if (mounted) return mounted

    if (this.wildcard && this.wildcard.handlers.size > 0 && accept(this.wildcard)) {
      params[this.wildcard.name] = segments.slice(index).join('/')
      return { node: this.wildcard, layers: [], pattern: this.wildcard.path }
    }

    return undefined
  }

  /**
   * Match the rest of the path against the routers mounted here, in the order they were mounted.
   */
  #matchMounts(
    segments: readonly string[],
    index: number,
    params: Params,
    accept: Accept,
  ): Found | undefined {
    for (const root of this.mounts) {
      const found = root.match(segments, index, params, accept)
      if (found) {
        found.pattern = this.path + found.pattern
        return found
      }
    }
    return undefined
  }

  /**
   * Find the router with the longest prefix that matches the path, starting with this one, which
   * must be a router root. Used when no route matches.
   *
   * With equally long prefixes, static segments win over parameters, routers mounted in another
   * over that one, and otherwise the one mounted first.
   */
  closest(segments: readonly string[], index: number): Closest {
    const closest: Closest = this.#closestMount(segments, index) ?? {
      depth: index,
      layers: [],
      params: Object.create(null),
    }
    if (this.middleware.length > 0) closest.layers.push(this)
    return closest
  }

  /**
   * Find the closest router among those mounted here or further down.
   */
  #closestMount(segments: readonly string[], index: number): Closest | undefined {
    const found: (Closest | undefined)[] = []

    const segment = segments[index]
    if (segment !== undefined) {
      const child = this.children.get(segment)
      if (child) found.push(child.#closestMount(segments, index + 1))

      if (this.param) {
        const closest = this.param.#closestMount(segments, index + 1)
        if (closest) closest.params[this.param.name] ??= segment
        found.push(closest)
      }
    }
    for (const root of this.mounts) found.push(root.closest(segments, index))

    return found.reduce(
      (best, next) => (next && (!best || next.depth > best.depth) ? next : best),
      undefined,
    )
  }

  /**
   * Wrap a handler so this node's middleware runs before it.
   */
  wrap(handler: Handler): Handler {
    const stack = this.#stack()
    return (ctx) =>
      stack(ctx, async () => {
        await handler(ctx)
      })
  }

  /**
   * This node's middleware combined into one function.
   *
   * Composing once is enough: the result reads `middleware` on every run, so middleware added
   * later is included.
   */
  #stack(): ReturnType<typeof compose> {
    this.#composed ??= compose(this.middleware)
    return this.#composed
  }
  #composed?: ReturnType<typeof compose>

  /**
   * Whether `target` is this node or can be reached from it, through children and mounts.
   *
   * Used to refuse mounts that would make the trie loop.
   */
  reaches(target: Node): boolean {
    if (this === target) return true
    return this.#next().some((node) => node.reaches(target))
  }

  /**
   * Lock this node and every node reachable from it, so mounted routers are locked too.
   */
  lock(): void {
    if (this.locked) return

    this.locked = true
    for (const node of this.#next()) node.lock()
  }

  /**
   * Nodes one step away: children, parameter, wildcard and mounted router roots.
   */
  #next(): Node[] {
    const next = [...this.children.values(), ...this.mounts]
    if (this.param) next.push(this.param)
    if (this.wildcard) next.push(this.wildcard)
    return next
  }
}
