/**
 * Phantom marker that carries the value type of a `StoreKey`.
 *
 * @internal
 */
declare const valueType: unique symbol

/**
 * Phantom marker that carries the scope of a `StoreKey`.
 *
 * @internal
 */
declare const scopeType: unique symbol

/**
 * Typed identifier for a value in a `Store`.
 *
 * Use it instead of augmenting the store's interface when the key should stay private to a
 * module or package: only code that can import the key can read or write the value with its
 * type.
 *
 * `Scope` ties the key to one kind of store, so a config key can't be used to read request
 * state by mistake.
 *
 * @see config for app configuration.
 * @see state for request state.
 * @see storeKey for stores of your own.
 */
export interface StoreKey<T, Scope extends string = string> {
  /**
   * Name the value is stored under.
   */
  readonly name: string

  /**
   * Create the value returned by `Store.get()` when the key has not been set.
   *
   * Called at most once per store, which keeps the result.
   */
  readonly init?: () => T

  /**
   * @internal
   */
  readonly [valueType]?: T

  /**
   * @internal
   */
  readonly [scopeType]?: Scope
}

/**
 * Create a typed key for a store of your own.
 *
 * Give `init` to make the key always readable. It is called once per store, the first time
 * the key is read before being set. Without it, reading the key before it has been set throws.
 *
 * Keys made here only work with stores without a scope, such as `new Store()`. Use `config`
 * for the app and `state` for the context.
 *
 * ```ts
 * const visits = storeKey('visits', () => new Map<string, number>())
 *
 * const store = new Store()
 * store.get(visits).set('/', 1)
 * store.get(visits).get('/') // 1
 * ```
 */
export function storeKey<T>(name: string, init?: () => T): StoreKey<T> {
  return createKey(name, init)
}

/**
 * Create a frozen key in any scope.
 *
 * @internal
 */
export function createKey<T, Scope extends string>(
  name: string,
  init?: () => T,
): StoreKey<T, Scope> {
  return Object.freeze(init ? { name, init } : { name })
}

/**
 * Typed key/value store.
 *
 * Values are read and written with either a key of `S` or a `StoreKey` in the same scope.
 * Both share the same values, so a key named `http.trustProxy` reads the same value as
 * `'http.trustProxy'`.
 *
 * `S` is usually an interface that packages and applications extend through module
 * augmentation, see `Configuration` and `State`.
 *
 * ```ts
 * const store = new Store<{ user: string }>()
 * store.set('user', 'tobias')
 * store.get('user') // string
 * store.has('user') // true
 * ```
 */
export default class Store<S extends object = Record<never, never>, Scope extends string = string> {
  /**
   * Values that have been set, by key name.
   */
  readonly #values: Map<string, unknown>

  /**
   * Values created by `StoreKey.init`, by key name. Kept apart so they don't count as set.
   */
  readonly #defaults = new Map<string, unknown>()

  /**
   * Whether `lock()` has been called, so values can no longer be set.
   */
  get locked(): boolean {
    return this.#locked
  }
  #locked = false

  /**
   * Create a store, optionally seeded with initial values.
   */
  constructor(values?: Partial<S>) {
    this.#values = new Map(values ? Object.entries(values) : [])
  }

  /**
   * Read a value.
   *
   * A `StoreKey` that has not been set gets its value from `init`, which is called once and
   * kept, so changes to an object it returns stick.
   *
   * ```ts
   * app.get('exposeErrors')
   * app.get(databaseUrl)
   * ```
   *
   * @throws {Error} When the key has not been set and has no `init`.
   */
  get<K extends keyof S & string>(key: K): S[K]
  get<T>(key: StoreKey<T, Scope>): T
  get(key: string | StoreKey<unknown, Scope>): unknown {
    const name = typeof key === 'string' ? key : key.name
    if (this.#values.has(name)) return this.#values.get(name)
    if (this.#defaults.has(name)) return this.#defaults.get(name)

    if (typeof key !== 'string' && key.init) {
      const value = key.init()
      this.#defaults.set(name, value)
      return value
    }

    throw new Error(`Key "${name}" has not been set.`)
  }

  /**
   * Write a value.
   *
   * ```ts
   * app.set('http.trustProxy', true).set(databaseUrl, 'postgres://localhost/app')
   * ```
   *
   * @throws {Error} When the store is locked.
   */
  set<K extends keyof S & string>(key: K, value: S[K]): this
  set<T>(key: StoreKey<T, Scope>, value: T): this
  set(key: string | StoreKey<unknown, Scope>, value: unknown): this {
    const name = typeof key === 'string' ? key : key.name
    if (this.#locked) throw new Error(`Key "${name}" can't be set, the store is locked.`)
    this.#values.set(name, value)
    return this
  }

  /**
   * Prevent values from being set from now on. It can't be undone.
   *
   * Reading still works, also for keys that get their value from `init`. Objects in the store
   * are not frozen.
   */
  lock(): this {
    this.#locked = true
    return this
  }

  /**
   * Check if a value has been set.
   *
   * A value created by `StoreKey.init` does not count as set.
   *
   * ```ts
   * if (!app.has(databaseUrl)) throw new Error('Set a database URL')
   * ```
   */
  has(key: (keyof S & string) | StoreKey<unknown, Scope>): boolean {
    return this.#values.has(typeof key === 'string' ? key : key.name)
  }
}
