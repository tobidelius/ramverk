import Application from '../../src/application.js'
import { config } from '../../src/configuration.js'

describe('config', () => {
  it('throws when read before being set, without a default', () => {
    const app = new Application()
    const url = config<string>('db.url')

    expect(() => app.get(url)).toThrow('Key "db.url" has not been set.')
    expect(app.set(url, 'postgres://localhost/app').get(url)).toBe('postgres://localhost/app')
  })

  it('returns the default until set', () => {
    const app = new Application()
    const poolSize = config('db.poolSize', 10)

    expect(app.get(poolSize)).toBe(10)
    expect(app.has(poolSize)).toBe(false)
    expect(app.set(poolSize, 20).get(poolSize)).toBe(20)
  })

  it('accepts undefined as an explicit default', () => {
    const key = config<string | undefined>('optional', undefined)

    expect(new Application().get(key)).toBeUndefined()
  })

  it('reads the same value as the built-in key with that name', () => {
    const app = new Application().set('http.trustProxy', true)

    expect(app.get(config<boolean>('http.trustProxy'))).toBe(true)
  })
})
