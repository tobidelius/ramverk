import HttpError from './error.js'

/**
 * Limits that protect against oversized or malicious input.
 */
export interface UrlencodedOptions {
  /**
   * Maximum input size in bytes. Defaults to 4 MiB.
   */
  maxSize?: number

  /**
   * Maximum number of `&` separated parameters. Defaults to 4096.
   */
  maxParams?: number

  /**
   * Maximum levels in a parameter name, where `a[b][c]` has three. Defaults to 32.
   */
  maxDepth?: number
}

/**
 * Value under a nested name, with `Leaf` as the type of single values.
 *
 * @internal
 */
export type NestedValue<Leaf> = Leaf | null | NestedValue<Leaf>[] | NestedParams<Leaf>

/**
 * Parameters with names expanded into nested objects and arrays. The objects have no
 * prototype, so any name is safe to use as key.
 *
 * @internal
 */
export interface NestedParams<Leaf> {
  [name: string]: NestedValue<Leaf> | undefined
}

/**
 * Parsed value. It is `null` for a name without `=`.
 */
export type UrlencodedValue = NestedValue<string>

/**
 * Parsed parameters. The object has no prototype, so any name is safe to use as key.
 */
export type UrlencodedParams = NestedParams<string>

/**
 * What was wrong with the input:
 *
 * - `limit`: it exceeds one of the limits in `UrlencodedOptions`
 * - `type`: a name is used as different types, such as `a=1&a[]=2`
 * - `encoding`: it has malformed percent-encoding or is not valid UTF-8
 */
export type UrlencodedErrorCode = 'limit' | 'type' | 'encoding'

/**
 * Thrown when urlencoded input from the client can't be parsed.
 *
 * It is an `HttpError` with status 400, so its message is shown to the client. Check `code`
 * to tell the causes apart.
 *
 * ```ts
 * try {
 *   ctx.request.query
 * } catch (error) {
 *   if (error instanceof UrlencodedError && error.code === 'limit') log.warn(error.message)
 *   throw error
 * }
 * ```
 */
export class UrlencodedError extends HttpError {
  /**
   * Name of the error class.
   */
  override readonly name = 'UrlencodedError'

  /**
   * What was wrong with the input.
   */
  readonly code: UrlencodedErrorCode

  /**
   * Create an error for input that can't be parsed.
   *
   * @internal
   */
  constructor(code: UrlencodedErrorCode, message: string) {
    super(400, message)
    this.code = code
  }
}

/**
 * Parse a query string or an `application/x-www-form-urlencoded` body.
 *
 * Names are expanded into nested objects and arrays the same way as in Ruby on Rails.
 *
 * ```ts
 * parseUrlencoded('user[name]=Ada&user[tags][]=a&user[tags][]=b')
 * // { user: { name: 'Ada', tags: ['a', 'b'] } }
 *
 * parseUrlencoded('items[][id]=1&items[][id]=2')
 * // { items: [{ id: '1' }, { id: '2' }] }
 * ```
 *
 * @throws {UrlencodedError} If the input is malformed or exceeds a limit.
 * @internal
 */
export default function parseUrlencoded(
  input: string,
  options: UrlencodedOptions = {},
): UrlencodedParams {
  const { maxSize = 4 * 1024 * 1024, maxParams = 4096, maxDepth = 32 } = options
  const params = createParams<string>()
  if (input === '') return params

  if (Buffer.byteLength(input) > maxSize) {
    throw new UrlencodedError('limit', `Input exceeds the limit of ${maxSize} bytes`)
  }

  // Splitting stops just past the limit, so excess parameters cost nothing. `split()` wraps
  // limits that don't fit in 32 bits, which would turn `Infinity` into 0.
  const pairs = input.split('&', Math.min(maxParams + 1, 2 ** 32 - 1))
  if (pairs.length > maxParams) {
    throw new UrlencodedError('limit', `Input exceeds the limit of ${maxParams} parameters`)
  }

  for (const rawPair of pairs) {
    const pair = rawPair.replace(/^ +/, '')
    if (pair === '') continue

    const separator = pair.indexOf('=')
    const name = decode(separator === -1 ? pair : pair.slice(0, separator))
    const value = separator === -1 ? null : decode(pair.slice(separator + 1))
    if (name !== '') storeParam(params, name, value, maxDepth)
  }

  return params
}

/**
 * Create an empty object for nested parameters, without a prototype.
 *
 * @internal
 */
export function createParams<Leaf>(): NestedParams<Leaf> {
  return Object.create(null)
}

/**
 * Store a value under a name that may be nested, such as `post[tags][]`, expanded the same way
 * as in Ruby on Rails.
 *
 * @throws {UrlencodedError} When the name is deeper than `maxDepth` levels, or used as
 * different types.
 * @internal
 */
export function storeParam<Leaf>(
  params: NestedParams<Leaf>,
  name: string,
  value: Leaf | null,
  maxDepth: number,
): void {
  store(params, name, value, 0, maxDepth)
}

function decode(value: string): string {
  try {
    return decodeURIComponent(value.replaceAll('+', ' '))
  } catch {
    throw new UrlencodedError('encoding', 'Input has invalid percent-encoding')
  }
}

/**
 * Store a value under a possibly nested name.
 *
 * Follows `store_nested_param` in Rails' `ActionDispatch::ParamBuilder`, including how it
 * treats malformed names. Returns what the parent should hold: `params`, or an array when
 * the name is `[]`.
 */
function store<Leaf>(
  params: NestedParams<Leaf>,
  name: string,
  value: Leaf | null,
  depth: number,
  maxDepth: number,
): NestedParams<Leaf> | NestedValue<Leaf>[] {
  if (depth >= maxDepth) {
    throw new UrlencodedError('limit', `Parameter exceeds the limit of ${maxDepth} levels`)
  }

  const [key, rest] = splitName(name, depth)

  if (rest === '') {
    if (key === '[]' && depth > 0) return value === null ? [] : [value]
    params[key] = value
  } else if (rest === '[') {
    params[name] = value
  } else if (rest === '[]') {
    const list = fetchArray(params, key)
    // Rails drops nulls from arrays, so that `id[]` can't turn into an `IS NULL` query.
    if (value !== null) list.push(value)
  } else if (rest.startsWith('[]')) {
    const list = fetchArray(params, key)
    // `[][y]` is an object in an array. Anything else, such as `[][y][z]`, is kept nested.
    const childName = /^\[\]\[([^[\]]+)\]$/.exec(rest)?.[1] ?? rest.slice(2)
    const last = list.at(-1)

    // Keep filling the last object until a name repeats, which starts the next one.
    if (isParams(last) && !hasName(last, childName)) {
      store(last, childName, value, depth + 1, maxDepth)
    } else {
      list.push(store(createParams<Leaf>(), childName, value, depth + 1, maxDepth))
    }
  } else {
    params[key] = store(fetchParams(params, key), rest, value, depth + 1, maxDepth)
  }

  return params
}

/**
 * Split a name into its first key and the rest, such as `a[b][c]` into `a` and `[b][c]`.
 */
function splitName(name: string, depth: number): [key: string, rest: string] {
  if (depth === 0) {
    // A leading bracket is part of the key.
    const start = name.indexOf('[', 1)
    return start === -1 ? [name, ''] : [name.slice(0, start), name.slice(start)]
  }

  if (name.startsWith('[]')) return ['[]', name.slice(2)]

  const end = name.startsWith('[') ? name.indexOf(']') : -1
  return end === -1 ? [name, ''] : [name.slice(1, end), name.slice(end + 1)]
}

function fetchArray<Leaf>(params: NestedParams<Leaf>, key: string): NestedValue<Leaf>[] {
  params[key] ??= []
  const value = params[key]
  if (!Array.isArray(value)) throw typeError(key, 'an array')
  return value
}

function fetchParams<Leaf>(params: NestedParams<Leaf>, key: string): NestedParams<Leaf> {
  params[key] ??= createParams<Leaf>()
  const value = params[key]
  if (!isParams(value)) throw typeError(key, 'an object')
  return value
}

function typeError(key: string, expected: string): UrlencodedError {
  return new UrlencodedError('type', `Expected parameter "${key}" to be ${expected}`)
}

/**
 * Whether a value is a nested object. Only those have no prototype, so a leaf that is an
 * object, such as an uploaded file, is not mistaken for one.
 */
function isParams<Leaf>(value: NestedValue<Leaf> | undefined): value is NestedParams<Leaf> {
  return typeof value === 'object' && value !== null && Object.getPrototypeOf(value) === null
}

/**
 * Whether a nested name, such as `b[c]`, has already been stored.
 */
function hasName<Leaf>(params: NestedParams<Leaf>, name: string): boolean {
  if (name.includes('[]')) return false

  let current: NestedValue<Leaf> | undefined = params
  for (const key of name.split(/[[\]]+/)) {
    if (key === '') continue
    if (!isParams(current) || !Object.hasOwn(current, key)) return false
    current = current[key]
  }
  return true
}
