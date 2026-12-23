import compose, { type Middleware } from '../../src/compose.js'
import { createContext } from '../support/http.js'

describe('compose', () => {
  const ctx = createContext()

  /** Middleware that logs on the way in and on the way out. */
  function logger(log: string[], name: string): Middleware {
    return async (_ctx, next) => {
      log.push(`${name} in`)
      await next()
      log.push(`${name} out`)
    }
  }

  it('runs middleware in order on the way in and in reverse on the way out', async () => {
    const log: string[] = []

    await compose([logger(log, 'a'), logger(log, 'b')])(ctx)

    expect(log).toEqual(['a in', 'b in', 'b out', 'a out'])
  })

  it('passes the same context to all middleware', async () => {
    const seen: unknown[] = []
    const record: Middleware = (ctx, next) => {
      seen.push(ctx)
      return next()
    }

    await compose([record, record])(ctx)

    expect(seen).toHaveLength(2)
    expect(seen.every((value) => value === ctx)).toBe(true)
  })

  it('stops when a middleware does not call next', async () => {
    const skipped = vi.fn()
    const final = vi.fn()

    await compose([() => {}, skipped])(ctx, final)

    expect(skipped).not.toHaveBeenCalled()
    expect(final).not.toHaveBeenCalled()
  })

  it('awaits returned promises but resolves without a value', async () => {
    let finished = false

    const result = await compose([
      async () => {
        await new Promise((resolve) => setImmediate(resolve))
        finished = true
        return 'ignored'
      },
    ])(ctx)

    expect(finished).toBe(true)
    expect(result).toBeUndefined()
  })

  it('resolves without middleware, calling next if given', async () => {
    const final = vi.fn(async () => {})

    await expect(compose([])(ctx)).resolves.toBeUndefined()
    await compose([])(ctx, final)

    expect(final).toHaveBeenCalledTimes(1)
  })

  it('can be nested', async () => {
    const log: string[] = []
    const inner = compose([logger(log, 'b'), logger(log, 'c')])

    await compose([logger(log, 'a'), inner, logger(log, 'd')])(ctx)

    expect(log).toEqual(['a in', 'b in', 'c in', 'd in', 'd out', 'c out', 'b out', 'a out'])
  })

  it('includes middleware added to the array later', async () => {
    const middleware: Middleware[] = []
    const run = compose(middleware)
    const added = vi.fn()
    middleware.push(added)

    await run(ctx)

    expect(added).toHaveBeenCalledTimes(1)
  })

  it('can run several times, also concurrently', async () => {
    const handler = vi.fn()
    const run = compose([(_ctx, next) => next(), handler])

    await Promise.all([run(ctx), run(ctx)])
    await run(ctx)

    expect(handler).toHaveBeenCalledTimes(3)
  })

  describe('errors', () => {
    const error = new Error('boom')
    const throwing: Middleware = () => {
      throw error
    }

    it('rejects when a middleware throws synchronously or rejects', async () => {
      await expect(compose([throwing])(ctx)).rejects.toBe(error)
      await expect(compose([() => Promise.reject(error)])(ctx)).rejects.toBe(error)
    })

    it('rejects when the final next fails', async () => {
      await expect(compose([])(ctx, () => Promise.reject(error))).rejects.toBe(error)
    })

    it('lets earlier middleware catch errors from later middleware', async () => {
      let caught: unknown

      await compose([
        async (_ctx, next) => {
          try {
            await next()
          } catch (error) {
            caught = error
          }
        },
        throwing,
      ])(ctx)

      expect(caught).toBe(error)
    })

    it('turns synchronous errors into rejections of next', async () => {
      const onRejected = vi.fn()

      await compose([(_ctx, next) => next().catch(onRejected), throwing])(ctx)

      expect(onRejected).toHaveBeenCalledWith(error)
    })

    it('rejects when next is called more than once', async () => {
      const handler = vi.fn()
      const twice: Middleware = async (_ctx, next) => {
        await next()
        await next()
      }

      await expect(compose([twice, handler])(ctx)).rejects.toThrow('next() called multiple times')
      expect(handler).toHaveBeenCalledTimes(1)
    })

    it('rejects when the last middleware calls next more than once', async () => {
      const final = vi.fn(async () => {})

      await expect(
        compose([(_ctx, next) => Promise.all([next(), next()])])(ctx, final),
      ).rejects.toThrow('next() called multiple times')
      expect(final).toHaveBeenCalledTimes(1)
    })
  })
})
