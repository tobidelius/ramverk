/**
 * One part of a route pattern, between two slashes.
 *
 * - `static` matches the exact text, like `users`.
 * - `param` matches any single segment, like `:id`.
 * - `wildcard` matches the rest of the path, one or more segments, like `*path`.
 */
export type Segment =
  | { type: 'static'; value: string }
  | { type: 'param'; name: string }
  | { type: 'wildcard'; name: string }

/**
 * Split a path into its segments.
 *
 * Empty segments are dropped, so `/users/` and `//users` are the same as `/users`.
 */
export function split(path: string): string[] {
  return path.split('/').filter((segment) => segment !== '')
}

/**
 * Decode a percent-encoded segment, or return it unchanged when it is malformed.
 */
export function decode(segment: string): string {
  try {
    return decodeURIComponent(segment)
  } catch {
    return segment
  }
}

/**
 * Parse a route pattern into segments.
 *
 * ```ts
 * parse('/users/:id/files/*path')
 * // static users, param id, static files, wildcard path
 * ```
 *
 * @throws {Error} When the pattern does not start with `/`, a name is missing, invalid or used
 * twice, or a wildcard is not the last segment.
 */
export function parse(pattern: string): Segment[] {
  if (!pattern.startsWith('/')) throw new Error(`Route "${pattern}" must start with "/"`)

  const parts = split(pattern)
  const names = new Set<string>()

  return parts.map((part, index): Segment => {
    const prefix = part[0]
    if (prefix !== ':' && prefix !== '*') return { type: 'static', value: part }

    const name = part.slice(1)
    if (!/^\w+$/.test(name)) {
      throw new Error(
        `Route "${pattern}" has an invalid name "${part}": use letters, digits and _ only`,
      )
    }
    if (names.has(name)) throw new Error(`Route "${pattern}" uses the name "${name}" twice`)
    names.add(name)

    if (prefix === ':') return { type: 'param', name }

    if (index !== parts.length - 1) {
      throw new Error(`Route "${pattern}" must end with its wildcard "${part}"`)
    }
    return { type: 'wildcard', name }
  })
}
