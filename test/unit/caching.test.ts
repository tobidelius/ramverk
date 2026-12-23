import { once } from 'node:events'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { Readable } from 'node:stream'
import Application from '../../src/application.js'
import type { Middleware } from '../../src/compose.js'
import type { ResponseBody } from '../../src/http/response.js'

describe('caching', () => {
  let app: Application
  let server: Server | undefined

  beforeEach(() => {
    app = new Application()
  })

  afterEach(() => {
    server?.closeAllConnections()
    server?.close()
    server = undefined
  })

  async function send(init?: RequestInit): Promise<Response> {
    if (!server) {
      server = createServer(await app.listener()).listen(0, '127.0.0.1')
      await once(server, 'listening')
    }
    return fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}`, {
      // Otherwise fetch sends `cache-control: no-cache` along with conditional headers.
      cache: 'default',
      ...init,
    })
  }

  const hello: Middleware = (ctx) => {
    ctx.response.body = 'hello'
  }

  function respond(
    { status = 200, body }: { status?: number; body: ResponseBody },
    cacheControl?: string,
  ): Middleware {
    return (ctx) => {
      if (cacheControl) ctx.response.set('cache-control', cacheControl)
      ctx.response.status = status
      ctx.response.body = body
    }
  }

  it('sends an etag, and a 304 to clients that have it', async () => {
    app.use((ctx) => {
      ctx.response.set('x-name', 'a').body = 'hello'
    })

    const first = await send()
    const etag = first.headers.get('etag') ?? ''
    expect(first.status).toBe(200)
    expect(etag).toMatch(/^W\/"/)

    const second = await send({ headers: { 'if-none-match': etag } })
    expect(second.status).toBe(304)
    expect(await second.text()).toBe('')
    expect(second.headers.get('etag')).toBe(etag)
    expect(second.headers.get('cache-control')).toBe('private, no-cache')
    expect(second.headers.get('x-name')).toBe('a')
    expect(second.headers.has('content-type')).toBe(false)
    expect(second.headers.has('content-length')).toBe(false)
  })

  it('sends the same etag for HEAD', async () => {
    app.use(hello)

    const etag = (await send()).headers.get('etag')

    expect((await send({ method: 'HEAD' })).headers.get('etag')).toBe(etag)
  })

  it('lets middleware skip the work with ctx.fresh', async () => {
    const render = vi.fn(() => 'page')
    app.use((ctx) => {
      ctx.response.set('etag', '"v1"')
      if (ctx.fresh) return
      ctx.response.body = render()
    })

    expect(await (await send()).text()).toBe('page')
    expect((await send({ headers: { 'if-none-match': '"v1"' } })).status).toBe(304)
    expect(render).toHaveBeenCalledTimes(1)
  })

  it('does not send a stream that the client has, but closes it', async () => {
    const stream = new Readable({ read() {} })
    app.use((ctx) => {
      ctx.response.set('last-modified', new Date(0).toUTCString()).body = stream
    })

    const response = await send({ headers: { 'if-modified-since': new Date(0).toUTCString() } })

    expect(response.status).toBe(304)
    await vi.waitFor(() => expect(stream.destroyed).toBe(true))
  })

  it.each<[string, Middleware, RequestInit?]>([
    ['POST', hello, { method: 'POST' }],
    ['an empty body', () => {}],
    ['a stream', respond({ body: Readable.from(['a']) })],
    ['another status', respond({ status: 201, body: 'a' })],
    ['no-store', respond({ body: 'a' }, 'private, No-Store')],
    ['an error', () => Promise.reject(new Error('failed'))],
  ])('sends no etag for %s', async (_name, middleware, init) => {
    app.on('error', () => {}).use(middleware)

    expect((await send(init)).headers.has('etag')).toBe(false)
  })

  it('sends no etag when turned off, but keeps one that is set', async () => {
    app.set('http.etag', false).use((ctx) => {
      if (ctx.request.get('x-etag')) ctx.response.set('etag', '"a"')
      ctx.response.body = 'hello'
    })

    expect((await send()).headers.has('etag')).toBe(false)
    expect((await send({ headers: { 'x-etag': '1' } })).headers.get('etag')).toBe('"a"')
  })

  it.each([
    ['cache-control', 'public, max-age=60', 'public, max-age=60'],
    ['expires', new Date(0).toUTCString(), null],
    ['x-other', 'a', 'private, no-cache'],
  ])('with %s set to %j, cache-control is %j', async (name, value, expected) => {
    app.use((ctx) => {
      ctx.response.set(name, value)
    })

    expect((await send()).headers.get('cache-control')).toBe(expected)
  })

  it('does not let caches share errors, whatever the response allowed', async () => {
    app
      .on('error', () => {})
      .use((ctx) => {
        ctx.response.set('cache-control', 'public, max-age=60')
        throw new Error('failed')
      })

    expect((await send()).headers.get('cache-control')).toBe('private, no-cache')
  })
})
