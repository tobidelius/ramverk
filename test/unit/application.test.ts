import Application from '../../src/application.js'
import type { Middleware } from '../../src/compose.js'
import { config } from '../../src/configuration.js'
import HttpError from '../../src/http/error.js'

describe('Application', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it.each([
    { nodeEnv: undefined, env: 'development', exposeErrors: true },
    { nodeEnv: 'development', env: 'development', exposeErrors: true },
    { nodeEnv: 'test', env: 'test', exposeErrors: true },
    { nodeEnv: 'production', env: 'production', exposeErrors: false },
    { nodeEnv: 'staging', env: 'staging', exposeErrors: false },
  ])('uses env $env when NODE_ENV is $nodeEnv', ({ nodeEnv, env, exposeErrors }) => {
    vi.stubEnv('NODE_ENV', nodeEnv)
    const app = new Application()

    expect(app.env).toBe(env)
    expect(app.get('exposeErrors')).toBe(exposeErrors)
  })

  it('has the documented defaults', () => {
    const app = new Application()

    expect(app.get('http.tldLength')).toBe(1)
    expect(app.get('http.trustProxy')).toBe(false)
    expect(app.get('http.urlencoded.maxSize')).toBe(4_194_304)
    expect(app.get('http.urlencoded.maxParams')).toBe(4096)
    expect(app.get('http.urlencoded.maxDepth')).toBe(32)
    expect(app.get('http.body.maxSize')).toBe(1_048_576)
    expect(app.get('http.body.maxFileSize')).toBe(104_857_600)
    expect(app.get('http.body.maxFiles')).toBe(20)
    expect(app.get('http.body.maxMultipartSize')).toBe(115_343_360)
  })

  it('does not share configuration between applications', () => {
    new Application().set('http.tldLength', 2)

    expect(new Application().get('http.tldLength')).toBe(1)
  })

  describe('use', () => {
    it('accepts any number of middleware and can be chained', () => {
      const app = new Application()
      const noop: Middleware = () => {}

      expect(app.use(noop).use(noop, noop).use()).toBe(app)
    })

    it('throws when any middleware is not a function', () => {
      const app = new Application()

      expect(() => app.use(() => {}, 'nope' as unknown as Middleware)).toThrow(
        new TypeError('Middleware must be a function, got string'),
      )
    })
  })

  describe('on', () => {
    it('can be chained', () => {
      const app = new Application()

      expect(app.on('boot', () => {}).on('error', () => {})).toBe(app)
    })

    it.each(['nope', 'constructor'])('throws for unknown event %j', (event) => {
      expect(() => new Application().on(event as 'boot', () => {})).toThrow(
        new TypeError(`Unknown event "${event}"`),
      )
    })

    it('throws when the hook is not a function', () => {
      expect(() => new Application().on('error', 'nope' as unknown as () => void)).toThrow(
        new TypeError('Hook must be a function, got string'),
      )
    })

    it('refuses boot hooks once boot has started, but not error hooks', async () => {
      const app = new Application()
      await app.boot()

      expect(() => app.on('boot', () => {})).toThrow('before the application boots')
      expect(() => app.on('error', () => {})).not.toThrow()
    })
  })

  describe('report', () => {
    const logged = vi.spyOn(console, 'error')

    beforeEach(() => {
      logged.mockReset()
      logged.mockImplementation(() => {})
    })

    afterAll(() => {
      logged.mockRestore()
    })

    it('passes the error to error hooks without a context outside a request', () => {
      const error = new Error('job failed')
      const hook = vi.fn()

      new Application().on('error', hook).report(error)

      expect(hook).toHaveBeenCalledExactlyOnceWith(error, undefined)
      expect(logged).not.toHaveBeenCalled()
    })

    it('logs errors other than client errors without hooks', () => {
      const error = new Error('job failed')
      const app = new Application()

      app.report(error)
      app.report(new HttpError(404))

      expect(logged).toHaveBeenCalledExactlyOnceWith(error)
    })

    it('does not throw when a hook does', async () => {
      const error = new Error('hook failed')
      const app = new Application().on('error', () => {
        throw error
      })

      expect(() => app.report(new Error('job failed'))).not.toThrow()
      await vi.waitFor(() => expect(logged).toHaveBeenCalledExactlyOnceWith(error))
    })
  })

  describe('boot', () => {
    it('runs hooks in order and one at a time, with the application', async () => {
      const log: string[] = []
      const app = new Application()
      app.on('boot', async (booting) => {
        expect(booting).toBe(app)
        log.push('a start')
        await new Promise((resolve) => setImmediate(resolve))
        log.push('a end')
      })
      app.on('boot', () => {
        log.push('b')
      })
      expect(log).toEqual([])

      await app.boot()

      expect(log).toEqual(['a start', 'a end', 'b'])
    })

    it('runs hooks once, however many times it and listener are called', async () => {
      const hook = vi.fn()
      const app = new Application().on('boot', hook)

      await Promise.all([app.boot(), app.boot(), app.listener()])
      await app.listener()

      expect(hook).toHaveBeenCalledTimes(1)
    })

    it.each([
      [
        'throws',
        () => {
          throw new Error('no database')
        },
      ],
      ['rejects', () => Promise.reject(new Error('no database'))],
    ])('rejects and skips later hooks when a hook %s', async (_name, hook) => {
      const later = vi.fn()
      const app = new Application().on('boot', hook).on('boot', later)

      await expect(app.boot()).rejects.toThrow('no database')
      await expect(app.listener()).rejects.toThrow('no database')
      expect(later).not.toHaveBeenCalled()
    })
  })

  describe('limits', () => {
    it.each([Number.NaN, -1, 1.5, '10', undefined])('refuse to boot with %s', async (value) => {
      const app = new Application().set('http.body.maxSize', value as number)

      await expect(app.boot()).rejects.toThrow(
        new RangeError(
          `Configuration "http.body.maxSize" must be a non-negative integer or Infinity, got ${value}`,
        ),
      )
    })

    it('are checked after boot hooks have run', async () => {
      const app = new Application().on('boot', (app) => {
        app.set('http.body.maxFiles', Number.NaN)
      })

      await expect(app.listener()).rejects.toThrow(RangeError)
    })

    it.each([0, Number.POSITIVE_INFINITY])('can be %d', async (value) => {
      await expect(
        new Application().set('http.body.maxFiles', value).boot(),
      ).resolves.toBeUndefined()
    })
  })

  describe('http.cookies.secret', () => {
    const secret = 'a'.repeat(32)

    it.each([undefined, '', 'a'.repeat(31), [], [secret, 'short']])(
      'refuses to boot with %j',
      async (value) => {
        const app = new Application().set('http.cookies.secret', value as string)

        await expect(app.boot()).rejects.toThrow(
          new RangeError(
            'Configuration "http.cookies.secret" must be at least 32 characters, or a list of such secrets',
          ),
        )
      },
    )

    it.each([secret, [secret, secret]])('boots with %j', async (value) => {
      await expect(
        new Application().set('http.cookies.secret', value).boot(),
      ).resolves.toBeUndefined()
    })
  })

  describe('after boot', () => {
    it('refuses changes to configuration, which can still be read', async () => {
      const app = new Application()
      const poolSize = config('db.poolSize', 10)
      await app.boot()

      expect(() => app.set('http.tldLength', 2)).toThrow('Key "http.tldLength" can\'t be set')
      expect(() => app.set(poolSize, 20)).toThrow('Key "db.poolSize"')
      expect(app.get('http.tldLength')).toBe(1)
      expect(app.get(poolSize)).toBe(10)
    })

    it('refuses middleware', async () => {
      const app = new Application()
      await app.listener()

      expect(() => app.use(() => {})).toThrow(
        "Middleware can't be added once the application is locked",
      )
    })

    it('allows changes from boot hooks, also async ones', async () => {
      const app = new Application()
      app.on('boot', async () => {
        await new Promise((resolve) => setImmediate(resolve))
        app.set('http.tldLength', 2).use(() => {})
      })

      await app.boot()

      expect(app.get('http.tldLength')).toBe(2)
    })
  })

  it('does not resolve listener until boot has finished', async () => {
    const hook = Promise.withResolvers<void>()
    const resolved = vi.fn()
    const app = new Application().on('boot', () => hook.promise)

    const listener = app.listener().then(resolved)
    await new Promise((resolve) => setImmediate(resolve))
    expect(resolved).not.toHaveBeenCalled()

    hook.resolve()
    await listener
    expect(resolved).toHaveBeenCalledWith(expect.any(Function))
  })
})
