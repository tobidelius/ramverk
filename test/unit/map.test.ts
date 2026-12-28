import { once } from 'node:events'
import { createServer, request, type IncomingMessage, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import Application from '../../src/application.js'
import type { Middleware } from '../../src/compose.js'
import HttpError from '../../src/http/error.js'
import Routes from '../../src/router/routes.js'

describe('Application.map', () => {
  let app: Application
  let server: Server | undefined

  beforeEach(() => {
    app = new Application().set('exposeErrors', false)
  })

  afterEach(() => {
    server?.closeAllConnections()
    server?.close()
    server = undefined
  })

  /**
   * Boot the app, on the first call, and send it a request.
   */
  async function send(path: string, init?: RequestInit): Promise<Response> {
    if (!server) {
      server = createServer(await app.listener()).listen(0, '127.0.0.1')
      await once(server, 'listening')
    }
    return fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`, init)
  }

  it('answers requests with the params of the route', async () => {
    const result = app
      .map('/', (routes) => {
        routes.get('/', (ctx) => {
          ctx.response.body = 'home'
        })
      })
      .map('/orgs/:org', (routes) => {
        routes.get('/users/:id', async (ctx) => {
          expectTypeOf(ctx.params).toEqualTypeOf<{ org: string; id: string }>()
          ctx.response.body = `${ctx.params.org} ${ctx.params.id}`
        })
      })
      .map(
        '/admin',
        new Routes().post('/', (ctx) => {
          ctx.response.status = 201
        }),
      )
    expect(result).toBe(app)

    expect(await (await send('/')).text()).toBe('home')
    expect(await (await send('/orgs/a%20b/users/2?c=3')).text()).toBe('a b 2')
    expect((await send('/admin', { method: 'POST' })).status).toBe(201)
  })

  it('runs routes after all middleware, which can already see the params', async () => {
    const log: unknown[] = []
    app.map('/', (routes) => {
      routes.get('/:id', () => {
        log.push('route')
      })
    })
    app.use(async (ctx, next) => {
      log.push({ ...ctx.params })
      await next()
      log.push({ ...ctx.params })
    })

    await send('/1')

    expect(log).toEqual([{ id: '1' }, 'route', { id: '1' }])
  })

  it('does not run routes when middleware does not call next', async () => {
    const handler = vi.fn()
    app.map('/', new Routes().get('/', handler)).use((ctx) => {
      ctx.response.body = 'stopped'
    })

    expect(await (await send('/')).text()).toBe('stopped')
    expect((await send('/missing')).status).toBe(200)
    expect(handler).not.toHaveBeenCalled()
  })

  it('responds with 404 for unknown paths', async () => {
    app.map(
      '/',
      new Routes().get('/', () => {}),
    )

    const response = await send('/missing')

    expect(response.status).toBe(404)
    expect(await response.text()).toBe('Not Found')
  })

  it('responds with 405 and the allowed methods for unknown methods', async () => {
    app.map(
      '/',
      new Routes().get('/', () => {}).post('/', () => {}),
    )

    const response = await send('/', { method: 'DELETE' })

    expect(response.status).toBe(405)
    expect(response.headers.get('allow')?.split(', ').sort()).toEqual(['GET', 'HEAD', 'POST'])
  })

  it('lets middleware handle unknown paths', async () => {
    app.map('/', new Routes()).use(async (ctx, next) => {
      try {
        await next()
      } catch (error) {
        if (!(error instanceof HttpError) || error.status !== 404) throw error
        ctx.response.status = 404
        ctx.response.body = 'my own page'
      }
    })

    expect(await (await send('/missing')).text()).toBe('my own page')
  })

  it('supports CORS in a group, also for preflights and errors', async () => {
    app.map('/api', (api) => {
      api.use(async (ctx, next) => {
        ctx.response.set('access-control-allow-origin', '*')
        if (ctx.request.method === 'OPTIONS') {
          ctx.response.status = 204
          return
        }
        await next()
      })
      api.put('/items', () => {
        throw new HttpError(422)
      })
    })

    for (const [method, path, status] of [
      ['OPTIONS', '/api/items', 204],
      ['PUT', '/api/items', 422],
      ['POST', '/api/items', 405],
      ['GET', '/api/missing', 404],
    ] as const) {
      const response = await send(path, { method })
      expect(response.status).toBe(status)
      expect(response.headers.get('access-control-allow-origin')).toBe('*')
    }
    expect((await send('/other')).headers.has('access-control-allow-origin')).toBe(false)
  })

  it('tells all middleware which route the request matches', async () => {
    const seen: unknown[] = []
    const record: Middleware = (ctx, next) => {
      seen.push(ctx.route && `${ctx.route.method} ${ctx.route.pattern}`)
      return next()
    }
    app.use(record).map('/orgs/:org', (routes) => {
      routes.use(record).get('/repos/:repo', record, () => {})
    })

    await send('/orgs/1/repos/2')
    await send('/orgs/1/repos/2', { method: 'HEAD' })
    expect(seen.splice(0)).toEqual(Array(6).fill('GET /orgs/:org/repos/:repo'))

    await send('/orgs/1/repos/2', { method: 'POST' })
    await send('/orgs/1/missing')
    expect(seen.splice(0)).toEqual([undefined, undefined, undefined, undefined])
  })

  it('runs the route for a method that middleware has changed', async () => {
    app
      .use((ctx, next) => {
        if (ctx.request.body._method === 'delete') ctx.request.raw.method = 'DELETE'
        return next()
      })
      .use((ctx, next) => {
        ctx.response.set('x-route', String(ctx.route?.method))
        return next()
      })
      .map(
        '/',
        new Routes().post('/', () => {}).delete('/', () => {}),
      )

    const body = new URLSearchParams({ _method: 'delete' })
    expect((await send('/', { method: 'POST', body })).headers.get('x-route')).toBe('DELETE')
  })

  it('looks up the route once, however many times it is used', async () => {
    const resolve = vi.spyOn(Routes.prototype, 'resolve')
    app
      .use((ctx, next) => {
        void ctx.route
        void ctx.params
        return next()
      })
      .map(
        '/',
        new Routes().get('/', (ctx) => void ctx.route),
      )

    await send('/')

    expect(resolve).toHaveBeenCalledTimes(1)
    resolve.mockRestore()
  })

  it('answers HEAD without the body of the GET route', async () => {
    app.map(
      '/',
      new Routes().get('/', (ctx) => {
        ctx.response.body = 'hello'
      }),
    )

    const response = await send('/', { method: 'HEAD' })

    expect(response.status).toBe(200)
    expect(response.headers.get('content-length')).toBe('5')
    expect(await response.text()).toBe('')
  })

  it('does not match OPTIONS * with a parameter', async () => {
    const handler = vi.fn()
    app.map('/', new Routes().options('/:id', handler))
    await send('/')

    const { port } = (server as Server).address() as AddressInfo
    const req = request({ port, host: '127.0.0.1', method: 'OPTIONS', path: '*' }).end()
    const [res] = (await once(req, 'response')) as [IncomingMessage]
    res.resume()

    expect(res.statusCode).toBe(404)
    expect(handler).not.toHaveBeenCalled()
  })

  it('can be called from boot hooks, but not after boot', async () => {
    const routes = new Routes().get('/', () => {})
    app.on('boot', async (app) => {
      app.map('/', routes)
    })

    expect((await send('/')).status).toBe(200)

    expect(() => app.map('/a', new Routes())).toThrow('once the application is locked')
    expect(() => routes.get('/a', () => {})).toThrow('after the app has booted')
  })

  it('refuses invalid prefixes and values', () => {
    expect(() => app.map('admin', new Routes())).toThrow('must start with "/"')
    expect(() => app.map('/', undefined as unknown as Routes)).toThrow(TypeError)
  })
})
