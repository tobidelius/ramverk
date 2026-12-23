import { once } from 'node:events'
import { createReadStream, existsSync } from 'node:fs'
import { createServer, request, type IncomingMessage, type Server } from 'node:http'
import { connect, type AddressInfo } from 'node:net'
import { dirname } from 'node:path'
import { Readable } from 'node:stream'
import Application from '../../src/application.js'
import type { Middleware } from '../../src/compose.js'
import Context from '../../src/http/context.js'
import HttpError from '../../src/http/error.js'
import type { UploadedFile } from '../../src/http/multipart.js'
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

  it('sends text as text/plain unless it has another type', async () => {
    app.use((ctx) => {
      if (ctx.request.pathname === '/html') ctx.response.set('content-type', 'text/html')
      ctx.response.body = ctx.request.pathname === '/bytes' ? Buffer.from('a') : '<b>a</b>'
    })
    const type = async (path: string) => (await fetch(origin + path)).headers.get('content-type')

    expect(await type('/text')).toBe('text/plain; charset=utf-8')
    expect(await type('/html')).toBe('text/html')
    expect(await type('/bytes')).toBeNull()
  })

  it('refuses an invalid host before running middleware', async () => {
    const handler = vi.fn()
    app.use(handler)

    const req = request(origin, { headers: { host: 'a"><b' } }).end()
    const [res] = (await once(req, 'response')) as [IncomingMessage]
    res.resume()

    expect(res.statusCode).toBe(400)
    expect(handler).not.toHaveBeenCalled()
  })

  it('creates a context for each request', async () => {
    const seen = new Set<Context>()
    app.use((ctx) => {
      seen.add(ctx)
    })

    await Promise.all([fetch(origin), fetch(origin)])

    expect(seen.size).toBe(2)
  })

  it('sends an empty 200 when middleware handles the request without a body', async () => {
    app.use(() => {})

    const response = await fetch(origin)

    expect(response.status).toBe(200)
    expect(response.headers.get('content-length')).toBe('0')
    expect(await response.text()).toBe('')
  })

  it('sends a 404 when nothing handles the request', async () => {
    app.use((_ctx, next) => next())

    const response = await fetch(origin)

    expect(response.status).toBe(404)
    expect(await response.text()).toContain('Not Found')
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

  describe('request body', () => {
    const json = { 'content-type': 'application/json' }

    it('is parsed before any middleware runs', async () => {
      const seen: unknown[] = []
      app.use(
        (ctx, next) => {
          seen.push(ctx.request.body.name)
          return next()
        },
        (ctx) => {
          seen.push(ctx.request.body.name)
        },
      )

      await fetch(origin, { method: 'POST', body: new URLSearchParams({ name: 'Ada' }) })
      await fetch(origin, { method: 'POST', headers: json, body: '{"name":"Grace"}' })

      expect(seen).toEqual(['Ada', 'Ada', 'Grace', 'Grace'])
    })

    it('can be read by middleware when it has another type', async () => {
      app.use(async (ctx) => {
        ctx.response.body = Buffer.concat(await ctx.request.raw.toArray())
      })

      expect(await (await fetch(origin, { method: 'POST', body: 'plain' })).text()).toBe('plain')
    })

    it.each([
      ['http.body.maxSize', 5, 413],
      ['http.urlencoded.maxParams', 1, 400],
      ['http.urlencoded.maxDepth', 1, 400],
    ] as const)('is limited by %s', async (key, limit, status) => {
      const handler = vi.fn()
      const hook = vi.fn()
      app.set(key, limit).use(handler).on('error', hook)

      const response = await fetch(origin, {
        method: 'POST',
        body: new URLSearchParams('a[b]=1&c=2'),
      })

      expect(response.status).toBe(status)
      expect(handler).not.toHaveBeenCalled()
      expect(hook).toHaveBeenCalledTimes(1)
    })

    it('gives a 413 for a large body of unknown length, and keeps the connection', async () => {
      app.set('http.body.maxSize', 100_000).use(() => {})
      // A raw socket, since Node's client gives up the connection when answered early.
      const socket = connect((server.address() as AddressInfo).port, '127.0.0.1')
      let received = ''
      socket.on('data', (data) => {
        received += data
      })
      const chunk = `10000\r\n${' '.repeat(0x10000)}\r\n`

      try {
        socket.write('POST / HTTP/1.1\r\nhost: example.com\r\n')
        socket.write('content-type: application/json\r\ntransfer-encoding: chunked\r\n\r\n')
        socket.write(chunk.repeat(20))
        await vi.waitFor(() => expect(received).toContain('HTTP/1.1 413 '))

        socket.write(`${chunk.repeat(20)}0\r\n\r\n`)
        socket.write('GET / HTTP/1.1\r\nhost: example.com\r\n\r\n')
        await vi.waitFor(() => expect(received).toContain('HTTP/1.1 200 '))
      } finally {
        socket.destroy()
      }
    })

    describe('with files', () => {
      function upload(...sizes: number[]): FormData {
        const form = new FormData()
        for (const size of sizes) form.append('files[]', new Blob(['a'.repeat(size)]), 'a.txt')
        return form
      }

      it('has the files until the response has been sent', async () => {
        let path = ''
        app.use(async (ctx) => {
          const [file] = ctx.request.body.files as UploadedFile[]
          path = file?.path ?? ''
          ctx.response.body = createReadStream(path)
        })

        const response = await fetch(origin, { method: 'POST', body: upload(300_000) })

        expect((await response.text()).length).toBe(300_000)
        await vi.waitFor(() => expect(existsSync(dirname(path))).toBe(false))
      })

      it.each([
        ['http.body.maxFileSize', 9],
        ['http.body.maxFiles', 1],
        ['http.body.maxMultipartSize', 100],
      ] as const)('is limited by %s', async (key, limit) => {
        app.set(key, limit)

        expect((await fetch(origin, { method: 'POST', body: upload(10, 10) })).status).toBe(413)
      })

      it('keeps the connection after refusing a file', async () => {
        app.set('http.body.maxFileSize', 10).use(() => {})
        const socket = connect((server.address() as AddressInfo).port, '127.0.0.1')
        let received = ''
        socket.on('data', (data) => {
          received += data
        })
        const rest = 'a'.repeat(1_000_000)

        try {
          const start =
            '--x\r\ncontent-disposition: form-data; name="a"; filename="a"\r\n\r\naaaaaaaaaaaaaaaaaaaa'
          socket.write('POST / HTTP/1.1\r\nhost: example.com\r\n')
          socket.write('content-type: multipart/form-data; boundary=x\r\n')
          socket.write(`content-length: ${start.length + rest.length}\r\n\r\n${start}`)
          await vi.waitFor(() => expect(received).toContain('HTTP/1.1 413 '))

          socket.write(`${rest}GET / HTTP/1.1\r\nhost: example.com\r\n\r\n`)
          await vi.waitFor(() => expect(received).toContain('HTTP/1.1 200 '))
        } finally {
          socket.destroy()
        }
      })
    })

    it('is a client error when the client disconnects halfway', async () => {
      const handler = vi.fn()
      const hook = vi.fn()
      app.use(handler).on('error', hook)
      const req = request(origin, {
        method: 'POST',
        headers: { ...json, 'content-length': 100 },
      })
      req.on('error', () => {})
      const received = once(server, 'request')
      req.write('{')
      await received

      req.destroy()

      await vi.waitFor(() => expect(hook).toHaveBeenCalledTimes(1))
      expect(hook.mock.calls[0]?.[0]).toMatchObject({ status: 400, message: 'Request was aborted' })
      expect(handler).not.toHaveBeenCalled()
    })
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

    it('keeps headers that are not about the original response', async () => {
      const kept = {
        'access-control-allow-origin': '*',
        'content-security-policy': "default-src 'self'",
        vary: 'origin',
        'x-request-id': '1',
      }
      const removed = {
        'cache-control': 'public',
        'content-disposition': 'attachment',
        etag: '"a"',
        location: '/a',
        'set-cookie': 'a=1',
      }
      app.use((ctx) => {
        for (const [name, value] of Object.entries({ ...kept, ...removed })) {
          ctx.response.set(name, value)
        }
        throw new HttpError(422, undefined, { headers: { 'x-request-id': '2' } })
      })

      const headers = Object.fromEntries((await fetch(origin)).headers)

      expect(headers).toMatchObject({ ...kept, 'x-request-id': '2' })
      expect(headers['cache-control']).toBe('private, no-cache')
      for (const name of ['content-disposition', 'etag', 'location', 'set-cookie']) {
        expect(headers).not.toHaveProperty(name)
      }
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
