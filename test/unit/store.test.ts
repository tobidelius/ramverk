import Store, { createKey, storeKey } from '../../src/store.js'

describe('Store', () => {
  it('reads initial values', () => {
    const store = new Store<{ user: string; age: number }>({ user: 'ada' })

    expect(store.get('user')).toBe('ada')
    expect(store.has('user')).toBe(true)
    expect(store.has('age')).toBe(false)
  })

  it('overwrites values and can be chained', () => {
    const store = new Store<{ user: string; age: number }>({ user: 'ada' })

    expect(store.set('user', 'grace').set('age', 36)).toBe(store)
    expect(store.get('user')).toBe('grace')
    expect(store.get('age')).toBe(36)
  })

  it('throws when reading a key that has not been set', () => {
    const store = new Store<{ user: string }>()

    expect(() => store.get('user')).toThrow('Key "user" has not been set.')
    expect(() => store.get(storeKey('other'))).toThrow('Key "other" has not been set.')
  })

  it.each([undefined, null, false, 0, ''])('treats %j as a set value', (value) => {
    const store = new Store()
    const key = storeKey<unknown>('key', () => 'default')
    store.set(key, value)

    expect(store.has(key)).toBe(true)
    expect(store.get(key)).toBe(value)
  })

  it('does not find members of Object.prototype', () => {
    const store = new Store<{ constructor: unknown }>()

    expect(store.has('constructor')).toBe(false)
    expect(() => store.get('constructor')).toThrow()
  })

  it('shares values between a string and a key with the same name', () => {
    const store = new Store<{ user: string }>()
    const user = storeKey<string>('user')

    store.set('user', 'ada')
    expect(store.get(user)).toBe('ada')

    store.set(user, 'grace')
    expect(store.get('user')).toBe('grace')
  })

  it('refuses to set values once locked, but can still be read', () => {
    const store = new Store<{ user: string }>({ user: 'ada' })
    const list = storeKey('list', () => [] as string[])
    expect(store.locked).toBe(false)

    expect(store.lock()).toBe(store)

    expect(store.locked).toBe(true)
    expect(() => store.set('user', 'grace')).toThrow(
      'Key "user" can\'t be set, the store is locked.',
    )
    expect(() => store.set(list, ['a'])).toThrow('Key "list" can\'t be set')
    expect(store.get('user')).toBe('ada')
    expect(store.get(list)).toEqual([])
  })

  describe('key with init', () => {
    it('calls init once and keeps the result', () => {
      const init = vi.fn(() => [] as string[])
      const store = new Store()
      const key = storeKey('list', init)
      expect(init).not.toHaveBeenCalled()

      store.get(key).push('a')

      expect(store.get(key)).toEqual(['a'])
      expect(init).toHaveBeenCalledTimes(1)
    })

    it('calls init once when it returns undefined', () => {
      const init = vi.fn(() => undefined)
      const store = new Store()
      const key = storeKey('nothing', init)

      store.get(key)
      store.get(key)

      expect(init).toHaveBeenCalledTimes(1)
    })

    it('creates a separate value for each store', () => {
      const key = storeKey('list', () => [] as string[])

      expect(new Store().get(key)).not.toBe(new Store().get(key))
    })

    it('does not count the created value as set', () => {
      const store = new Store()
      const key = storeKey('count', () => 1)
      store.get(key)

      expect(store.has(key)).toBe(false)
    })

    it('prefers a value that is set, before or after init has run', () => {
      const init = vi.fn(() => 1)
      const key = storeKey('count', init)

      expect(new Store().set(key, 2).get(key)).toBe(2)
      expect(init).not.toHaveBeenCalled()

      const store = new Store()
      store.get(key)
      expect(store.set(key, 3).get(key)).toBe(3)
    })
  })
})

describe('createKey', () => {
  it('creates a frozen key, with init only when given', () => {
    const init = () => 1

    expect(createKey('a')).toEqual({ name: 'a' })
    expect(createKey('a')).not.toHaveProperty('init')
    expect(createKey('a', init)).toEqual({ name: 'a', init })
    expect(Object.isFrozen(createKey('a'))).toBe(true)
  })
})
