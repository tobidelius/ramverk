import { once } from 'node:events'
import { createServer, request, type IncomingMessage, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { Readable } from 'node:stream'
import Application from '../../src/application.js'
import type { Middleware } from '../../src/compose.js'
import Context from '../../src/http/context.js'
import HttpError from '../../src/http/error.js'
import type { ResponseBody } from '../../src/http/response.js'

describe('Application.listener', () => {
  let app: Application
  let server: Server
  let origin: string
  const logged = vi.spyOn(console, 'error')

  beforeEach(async () => {
    logged.mockReset()
    logged.mockImplementation(() => {})
    app = new Application().set('exposeErrors', false)
    // Boots on the first request instead of up front, so each test can set up the app first.
    server = createServer(async (req, res) => {
      const listener = await app.listener()
      listener(req, res)
    }).listen(0, '127.0.0.1')
    await once(server, 'listening')
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  })

  afterEach(async () => {
    server.closeAllConnections()
    await new Promise((resolve) => server.close(resolve))
  })

  afterAll(() => {
    logged.mockRestore()
  })

  function respondWith(body: ResponseBody, status = 200): Middleware {
    return (ctx) => {
      ctx.response.status = status
      ctx.response.body = body
    }
  }

  function throwing(error: unknown): Middleware {
    return () => {
      throw error
    }
  }

  it('runs middleware and sends the response', async () => {
    app.use(
      async (ctx, next) => {
        await next()
        ctx.response.set('x-path', ctx.request.pathname)
      },
      respondWith('Skapad å', 201),
    )

    const response = await fetch(`${origin}/posts?page=2`)

    expect(response.status).toBe(201)
    expect(response.headers.get('x-path')).toBe('/posts')
    expect(response.headers.get('content-length')).toBe('9')
    expect(await response.text()).toBe('Skapad å')
  })

  it('creates a context for each request', async () => {
    const seen = new Set<Context>()
    app.use((ctx) => {
      seen.add(ctx)
    })

    await Promise.all([fetch(origin), fetch(origin)])

    expect(seen.size).toBe(2)
  })

  it('sends an empty 200 without middleware', async () => {
    const response = await fetch(origin)

    expect(response.status).toBe(200)
    expect(response.headers.get('content-length')).toBe('0')
    expect(await response.text()).toBe('')
  })

  it('sends bytes', async () => {
    app.use(respondWith(new Uint8Array([0, 255])))

    expect(await (await fetch(origin)).bytes()).toEqual(new Uint8Array([0, 255]))
  })

  it.each([204, 304])('sends no body or length for status %d', async (status) => {
    app.use(respondWith('ignored', status))

    const response = await fetch(origin)

    expect(response.status).toBe(status)
    expect(response.headers.has('content-length')).toBe(false)
    expect(await response.text()).toBe('')
  })

  it('sends the length but not the body for HEAD', async () => {
    app.use(respondWith('hello'))

    const response = await fetch(origin, { method: 'HEAD' })

    expect(response.headers.get('content-length')).toBe('5')
    expect(await response.text()).toBe('')
  })

  it('leaves a response alone that middleware has sent itself', async () => {
    app.use((ctx) => {
      ctx.response.body = 'ignored'
      ctx.response.raw.end('raw')
    })

    expect(await (await fetch(origin)).text()).toBe('raw')
  })

  describe('streams', () => {
    it('sends all of a stream larger than the buffers', async () => {
      const chunk = Buffer.alloc(256 * 1024, 'a')
      app.use((ctx) => {
        ctx.response.body = Readable.from(Array(40).fill(chunk))
      })

      expect((await (await fetch(origin)).bytes()).length).toBe(40 * chunk.length)
    })

    it('destroys the stream without reading it for HEAD', async () => {
      const read = vi.fn()
      const stream = new Readable({ read })
      app.use(respondWith(stream))

      await fetch(origin, { method: 'HEAD' })

      await vi.waitFor(() => expect(stream.destroyed).toBe(true))
      expect(read).not.toHaveBeenCalled()
    })

    it.each([
      [
        'fails',
        () =>
          new Readable({
            read: () => {
              throw new Error('disk failure')
            },
          }),
      ],
      ['has chunks of the wrong type', () => Readable.from([{ id: 1 }])],
    ])('sends a 500 when a stream %s before the first chunk', async (_name, create) => {
      app.use((ctx) => {
        ctx.response.body = create()
      })

      const response = await fetch(origin)

      expect(response.status).toBe(500)
      expect(await response.text()).toBe('Internal Server Error')
      expect(logged).toHaveBeenCalledTimes(1)
    })

    it('closes the connection when a stream fails halfway', async () => {
      const error = new Error('disk failure')
      app.use((ctx) => {
        ctx.response.body = Readable.from(
          (async function* () {
            yield 'partial'
            throw error
          })(),
        )
      })

      await expect(fetch(origin).then((response) => response.text())).rejects.toThrow()
      expect(logged).toHaveBeenCalledWith(error)
    })

    it.each([
      ['waiting for data', () => new Readable({ read() {} })],
      ['waiting for the client', () => Readable.from(endless())],
    ])('destroys the stream when the client disconnects while %s', async (_name, create) => {
      const stream = create()
      if (_name === 'waiting for data') stream.push('first')
      app.use(respondWith(stream))

      const req = request(origin).end()
      const [res] = (await once(req, 'response')) as [IncomingMessage]
      res.on('error', () => {})
      // Give the server time to fill the buffers of the connection.
      await new Promise((resolve) => setTimeout(resolve, 50))
      req.destroy()

      await vi.waitFor(() => expect(stream.destroyed).toBe(true))
      expect(logged).not.toHaveBeenCalled()
    })

    function* endless() {
      while (true) yield Buffer.alloc(64 * 1024)
    }
  })

  describe('errors', () => {
    it('sends the status, headers and message of a client error, without logging', async () => {
      app.use(throwing(new HttpError(405, 'Use GET', { headers: { allow: 'GET' } })))

      const response = await fetch(origin)

      expect(response.status).toBe(405)
      expect(response.headers.get('allow')).toBe('GET')
      expect(response.headers.get('content-type')).toBe('text/plain; charset=utf-8')
      expect(await response.text()).toBe('Use GET')
      expect(logged).not.toHaveBeenCalled()
    })

    it.each([
      [new Error('secret'), 500, 'Internal Server Error'],
      [new HttpError(502, 'secret'), 502, 'Bad Gateway'],
      ['secret', 500, 'Internal Server Error'],
      [undefined, 500, 'Internal Server Error'],
    ])('hides and logs %s', async (error, status, text) => {
      app.use(throwing(error))

      const response = await fetch(origin)

      expect(response.status).toBe(status)
      expect(await response.text()).toBe(text)
      expect(logged).toHaveBeenCalledExactlyOnceWith(error)
    })

    it('sends the stack with exposeErrors', async () => {
      const error = new Error('secret')
      app.set('exposeErrors', true).use(throwing(error))

      expect(await (await fetch(origin)).text()).toBe(error.stack)
    })

    it('discards the headers and body of the original response', async () => {
      app.use((ctx) => {
        ctx.response.set('content-encoding', 'gzip').body = 'original'
        throw new HttpError(404)
      })

      const response = await fetch(origin)

      expect(response.headers.has('content-encoding')).toBe(false)
      expect(await response.text()).toBe('Not Found')
    })

    it('sends a 500 for an invalid status', async () => {
      app.use(respondWith('hello', 1000))

      expect((await fetch(origin)).status).toBe(500)
    })

    it('closes the connection when the error response fails, and keeps serving', async () => {
      app.use((ctx) => {
        if (ctx.request.pathname === '/bad') {
          throw new HttpError(400, undefined, { headers: { 'not valid': 'x' } })
        }
      })

      await expect(fetch(`${origin}/bad`)).rejects.toThrow()
      expect(logged).toHaveBeenCalledTimes(1)
      expect((await fetch(origin)).status).toBe(200)
    })

    it('keeps a finished response when middleware throws afterwards', async () => {
      const error = new Error('late')
      app.use((ctx) => {
        ctx.response.raw.end('done')
        throw error
      })

      expect(await (await fetch(origin)).text()).toBe('done')
      expect(logged).toHaveBeenCalledWith(error)
    })
  })

  describe('error hooks', () => {
    it('receive every error with its context, in place of logging', async () => {
      const clientError = new HttpError(404)
      const serverError = new Error('secret')
      const first = vi.fn()
      const second = vi.fn()
      app.on('error', first).on('error', second)
      app.use((ctx) => {
        throw ctx.request.pathname === '/missing' ? clientError : serverError
      })

      expect((await fetch(`${origin}/missing`)).status).toBe(404)
      expect((await fetch(`${origin}/broken`)).status).toBe(500)

      for (const hook of [first, second]) {
        expect(hook.mock.calls.map(([error, ctx]) => [error, ctx.request.pathname])).toEqual([
          [clientError, '/missing'],
          [serverError, '/broken'],
        ])
      }
      expect(logged).not.toHaveBeenCalled()
    })

    it('receive an error that middleware catches and reports, once', async () => {
      const error = new Error('secret')
      const hook = vi.fn()
      app.on('error', hook)
      app.use(async (ctx, next) => {
        try {
          await next()
        } catch (error) {
          ctx.app.report(error, ctx)
          ctx.response.status = 500
          ctx.response.body = 'Custom page'
        }
      }, throwing(error))

      const response = await fetch(origin)

      expect(response.status).toBe(500)
      expect(await response.text()).toBe('Custom page')
      expect(hook).toHaveBeenCalledExactlyOnceWith(error, expect.any(Context))
    })

    it('do not delay the response', async () => {
      app.on('error', () => new Promise(() => {})).use(throwing(new HttpError(404)))

      expect((await fetch(origin)).status).toBe(404)
    })

    it('are logged when they fail, without affecting the response or other hooks', async () => {
      const sync = new Error('sync')
      const async = new Error('async')
      const last = vi.fn()
      app.on('error', throwing(sync) as () => void)
      app.on('error', () => Promise.reject(async))
      app.on('error', last)
      app.use(throwing(new HttpError(404)))

      expect((await fetch(origin)).status).toBe(404)
      expect(last).toHaveBeenCalledTimes(1)
      expect(logged.mock.calls).toEqual([[sync], [async]])
    })
  })
})
