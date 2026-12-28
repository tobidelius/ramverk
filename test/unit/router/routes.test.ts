import type { Middleware } from '../../../src/compose.js'
import type HttpError from '../../../src/http/error.js'
import type { Handler } from '../../../src/router/handler.js'
import type { RouteParams } from '../../../src/router/match.js'
import Routes from '../../../src/router/routes.js'
import { createContext } from '../../support/http.js'

const noop = () => {}

/**
 * Find a route and run it. Returns the names that `log` recorded, in order.
 */
async function run(routes: Routes, method: string, path: string): Promise<string[]> {
  log = []
  const match = routes.find(method, path)
  await match?.handler?.(createContext())
  return log
}
let log: string[] = []

const endpoint = (name: string) => () => {
  log.push(name)
}

const layer =
  (name: string): Middleware =>
  async (_ctx, next) => {
    log.push(`${name} in`)
    await next()
    log.push(`${name} out`)
  }

describe('Routes', () => {
  describe('matching', () => {
    it.each([
      ['/', '/', {}],
      ['/users', '/users/', {}],
      ['/users', '//users', {}],
      ['/users/', '/users', {}],
      ['/users/:id', '/users/42', { id: '42' }],
      ['/users/:id', '/users/a%2Fb%20c', { id: 'a/b c' }],
      ['/users/:id', '/users/100%', { id: '100%' }],
      ['/å', '/%C3%A5', {}],
      ['/:a/:b', '/1/2', { a: '1', b: '2' }],
      ['/files/*path', '/files/a/b.txt', { path: 'a/b.txt' }],
      ['/:__proto__', '/x', JSON.parse('{"__proto__":"x"}')],
    ])('%j matches %j', (pattern, path, params) => {
      const match = new Routes().get(pattern, noop).find('GET', path)

      expect(match?.handler).toBe(noop)
      expect(Object.entries(match?.params ?? {}).sort()).toEqual(Object.entries(params))
    })

    it.each([
      ['/users', '/'],
      ['/users', '/Users'],
      ['/users', '/users/1'],
      ['/users/:id', '/users'],
      ['/users/:id', '/users/1/edit'],
      ['/files/*path', '/files'],
      ['/:any', '*'],
      ['/*any', '*'],
      ['/a', '/constructor'],
    ])('%j does not match %j', (pattern, path) => {
      expect(new Routes().get(pattern, noop).find('GET', path)).toBeNull()
    })

    it('prefers static segments, then parameters, then wildcards', async () => {
      const routes = new Routes()
        .get('/*path', endpoint('wildcard'))
        .get('/:id', endpoint('param'))
        .get('/new', endpoint('static'))

      expect(await run(routes, 'GET', '/new')).toEqual(['static'])
      expect(await run(routes, 'GET', '/1')).toEqual(['param'])
      expect(await run(routes, 'GET', '/1/2')).toEqual(['wildcard'])
    })

    it('goes back when a more specific branch leads nowhere', () => {
      const routes = new Routes()
        .get('/users/new', noop)
        .get('/users/:id/edit', noop)
        .get('/*path', noop)

      expect(routes.find('GET', '/users/new/edit')?.params).toEqual({ id: 'new' })
      expect(routes.find('GET', '/users/1/other')?.params).toEqual({ path: 'users/1/other' })
    })
  })

  describe('methods', () => {
    it.each(['get', 'post', 'put', 'patch', 'delete', 'head', 'options'] as const)(
      'adds routes with %s',
      (method) => {
        const routes = new Routes()

        expect(routes[method]('/', noop)).toBe(routes)
        expect(routes.find(method, '/')?.handler).toBe(noop)
        expect(routes.find('TRACE', '/')?.handler).toBeUndefined()
      },
    )

    it('adds routes for other methods, whatever the case', () => {
      expect(new Routes().add('propfind', '/', noop).find('PROPFIND', '/')?.handler).toBe(noop)
    })

    it('lists the methods of all matching routes when none has the method', () => {
      const routes = new Routes()
        .get('/users/new', noop)
        .post('/users/:id', noop)
        .map('/users', new Routes().put('/new', noop))

      const match = routes.find('DELETE', '/users/new')

      expect(match).toEqual({ handler: undefined, params: {}, methods: expect.any(Array) })
      expect(match?.methods.sort()).toEqual(['GET', 'HEAD', 'POST', 'PUT'])
    })

    it('skips a more specific route without the method', () => {
      const routes = new Routes().get('/users/new', noop).post('/users/:id', noop)

      expect(routes.find('POST', '/users/new')?.params).toEqual({ id: 'new' })
    })

    it('answers HEAD with the GET route, unless there is one for HEAD', async () => {
      const routes = new Routes()
        .get('/a', endpoint('get a'))
        .get('/b', endpoint('get b'))
        .head('/b', endpoint('head b'))
        .post('/c', noop)

      expect(await run(routes, 'HEAD', '/a')).toEqual(['get a'])
      expect(await run(routes, 'HEAD', '/b')).toEqual(['head b'])
      expect(routes.find('HEAD', '/c')).toMatchObject({ handler: undefined, methods: ['POST'] })
    })
  })

  describe('adding', () => {
    it('refuses the same route twice', () => {
      const routes = new Routes().get('/users/:id', noop)

      expect(() => routes.get('/users/:id/', noop)).toThrow('already added')
      expect(() => routes.post('/users/:id', noop)).not.toThrow()
    })

    it.each([
      ['/:id', '/:name', '":name" where another route uses ":id"'],
      ['/*id', '/*name', '"*name" where another route uses "*id"'],
    ])('refuses %j and %j together', (first, second, message) => {
      const routes = new Routes().get(first, noop)

      expect(() => routes.post(second, noop)).toThrow(message)
    })

    it('refuses handlers that are missing or not functions', () => {
      const routes = new Routes()

      expect(() => routes.get('/', ...([] as unknown as [Handler]))).toThrow(TypeError)
      expect(() => routes.get('/', 'a' as unknown as Handler)).toThrow(TypeError)
      expect(() => routes.use('a' as unknown as Middleware)).toThrow(TypeError)
      expect(routes.find('GET', '/')).toBeNull()
    })
  })

  describe('middleware', () => {
    it('runs around the endpoint, from the outermost router and in', async () => {
      const inner = new Routes().use(layer('inner')).get('/b', layer('route'), endpoint('endpoint'))
      const routes = new Routes().use(layer('1'), layer('2')).map('/a', inner)

      expect(await run(routes, 'GET', '/a/b')).toEqual([
        ...['1 in', '2 in', 'inner in', 'route in', 'endpoint'],
        ...['route out', 'inner out', '2 out', '1 out'],
      ])
    })

    it('runs only for routes of its own router, also those added before it', async () => {
      const routes = new Routes()
        .get('/a', endpoint('a'))
        .map('/b', new Routes().get('/', endpoint('b')).use(layer('b')))

      expect(await run(routes, 'GET', '/a')).toEqual(['a'])
      expect(await run(routes, 'GET', '/b')).toEqual(['b in', 'b', 'b out'])
    })

    it('stops the endpoint by not calling next', async () => {
      const routes = new Routes()
        .get('/route', endpoint('stop'), endpoint('never'))
        .map('/router', new Routes().use(endpoint('stop')).get('/', endpoint('never')))

      expect(await run(routes, 'GET', '/route')).toEqual(['stop'])
      expect(await run(routes, 'GET', '/router')).toEqual(['stop'])
    })

    it('passes on errors from the endpoint', async () => {
      const routes = new Routes().use(layer('a')).get('/', async () => {
        throw new Error('failed')
      })

      await expect(run(routes, 'GET', '/')).rejects.toThrow('failed')
    })
  })

  describe('map', () => {
    it('mounts a router or the routes added by a function', () => {
      const routes = new Routes()
        .map('/a', new Routes().get('/', noop).get('/b', noop))
        .map('/c', (nested) => {
          nested.get('/d', noop)
        })

      expect(routes.find('GET', '/a')?.handler).toBe(noop)
      expect(routes.find('GET', '/a/b')?.handler).toBe(noop)
      expect(routes.find('GET', '/c/d')?.handler).toBe(noop)
      expect(routes.find('GET', '/b')).toBeNull()
    })

    it('includes routes added later, at every prefix', () => {
      const shared = new Routes()
      const routes = new Routes().map('/a', shared).map('/b', shared)

      shared.get('/c', noop)

      expect(routes.find('GET', '/a/c')?.handler).toBe(noop)
      expect(routes.find('GET', '/b/c')?.handler).toBe(noop)
    })

    it('adds the parameters of the prefix', () => {
      const routes = new Routes().map('/orgs/:org', new Routes().get('/repos/:repo', noop))

      expect(routes.find('GET', '/orgs/a/repos/b')?.params).toEqual({ org: 'a', repo: 'b' })
    })

    it('uses the innermost value when a name is used at several levels', () => {
      const routes = new Routes().map('/users/:id', new Routes().get('/posts/:id', noop))

      expect(routes.find('GET', '/users/1/posts/2')?.params).toEqual({ id: '2' })
    })

    it('prefers own routes to mounted ones, except wildcards', async () => {
      const mounted = new Routes().get('/b', endpoint('mounted b')).get('/c', endpoint('mounted c'))
      const routes = new Routes()
        .map('/a', mounted)
        .get('/a/b', endpoint('own'))
        .get('/a/*path', endpoint('wildcard'))

      expect(await run(routes, 'GET', '/a/b')).toEqual(['own'])
      expect(await run(routes, 'GET', '/a/c')).toEqual(['mounted c'])
      expect(await run(routes, 'GET', '/a/d')).toEqual(['wildcard'])
    })

    it('tries routers at the same prefix in the order they were mounted', async () => {
      const routes = new Routes()
        .map('/', new Routes().get('/:id', endpoint('first')))
        .map('/', new Routes().get('/new', endpoint('second')).post('/new', endpoint('post')))

      expect(await run(routes, 'GET', '/new')).toEqual(['first'])
      expect(await run(routes, 'POST', '/new')).toEqual(['post'])
    })

    it('refuses invalid prefixes and values', () => {
      const routes = new Routes().get('/:id', noop)

      expect(() => routes.map('admin', new Routes())).toThrow('must start with "/"')
      expect(() => routes.map('/*path', new Routes())).toThrow('cannot end with a wildcard')
      expect(() => routes.map('/:name', new Routes())).toThrow('use the same name')
      expect(() => routes.map('/a', {} as Routes)).toThrow(TypeError)
    })

    it('refuses routers that would contain themselves', () => {
      const outer = new Routes()
      const inner = new Routes()
      outer.map('/inner', inner)

      expect(() => outer.map('/', outer)).toThrow('contains this router')
      expect(() => inner.map('/outer/:id', outer)).toThrow('contains this router')
    })
  })

  it('gives the full pattern and the method of the route', () => {
    const shared = new Routes().get('/', noop).get('/å/*path', noop)
    const routes = new Routes().map('/', shared).map('/a/:id', new Routes().map('/b/', shared))

    expect(routes.find('GET', '/')?.route).toEqual({ method: 'GET', pattern: '/' })
    expect(routes.find('head', '//a/1/b/')?.route).toEqual({ method: 'GET', pattern: '/a/:id/b' })
    expect(routes.find('GET', '/a/1/b/%C3%A5/x/y')?.route?.pattern).toBe('/a/:id/b/å/*path')
    expect(routes.find('POST', '/')?.route).toBeUndefined()
  })

  describe('resolve', () => {
    /**
     * Run what is resolved for a request, and get the log, the params and the error status.
     */
    async function resolve(routes: Routes, method: string, path: string) {
      log = []
      const { handler, params } = routes.resolve(method, path)
      let status = 200
      try {
        await handler(createContext())
      } catch (error) {
        status = (error as HttpError).status
      }
      return { log: log.filter((name) => !name.endsWith(' out')), params: { ...params }, status }
    }

    const api = new Routes()
      .use(layer('api'))
      .get('/items/:item', endpoint('item'))
      .map('/orgs/:org', new Routes().use(layer('org')).get('/repos', endpoint('repos')))
    const routes = new Routes()
      .use(layer('root'))
      .get('/', endpoint('home'))
      .map('/', new Routes().use(layer('pages')).get('/about', endpoint('about')))
      .map('/', new Routes().use(layer('other')).get('/contact', endpoint('contact')))
      .map('/api', api)
      .map('/:lang', new Routes().use(layer('lang')).get('/news', endpoint('news')))

    it.each([
      ['GET', '/api/items/1', 200, ['root in', 'api in', 'item'], { item: '1' }],
      ['OPTIONS', '/api/items/1', 405, ['root in', 'api in'], { item: '1' }],
      ['GET', '/api/missing', 404, ['root in', 'api in'], {}],
      ['GET', '/api', 404, ['root in', 'api in'], {}],
      ['GET', '/api/orgs/a/missing/b', 404, ['root in', 'api in', 'org in'], { org: 'a' }],
      ['POST', '/api/orgs/a/repos', 405, ['root in', 'api in', 'org in'], { org: 'a' }],
      ['GET', '/api/orgs', 404, ['root in', 'api in'], {}],
      ['GET', '/sv/missing', 404, ['root in', 'lang in'], { lang: 'sv' }],
      ['POST', '/contact', 405, ['root in', 'other in'], {}],
      ['POST', '/', 405, ['root in'], {}],
      ['OPTIONS', '*', 404, [], {}],
    ])('for %s %s gives %d', async (method, path, status, expected, params) => {
      expect(await resolve(routes, method, path)).toEqual({ log: expected, params, status })
    })

    it('uses the first of several routers at the same prefix', async () => {
      const both = new Routes()
        .map('/a', new Routes().use(layer('first')))
        .map('/a', new Routes().use(layer('second')))

      expect((await resolve(both, 'GET', '/a/missing')).log).toEqual(['first in'])
    })

    it('uses the innermost value when a name is used at several levels', async () => {
      const nested = new Routes().map('/:id', new Routes().map('/x/:id', new Routes()))

      expect((await resolve(nested, 'GET', '/1/x/2/missing')).params).toEqual({ id: '2' })
    })

    it('lets middleware answer instead of the error', async () => {
      const cors = new Routes().use(endpoint('preflight')).get('/', noop)

      expect(await resolve(cors, 'OPTIONS', '/')).toMatchObject({ log: ['preflight'], status: 200 })
    })
  })

  it('refuses all changes once locked, also in mounted routers', () => {
    const inner = new Routes()
    const outer = new Routes().map('/a/:b', inner)

    outer.lock()

    for (const routes of [outer, inner]) {
      expect(() => routes.get('/', noop)).toThrow('after the app has booted')
      expect(() => routes.use(noop)).toThrow('after the app has booted')
      expect(() => routes.map('/c', new Routes())).toThrow('after the app has booted')
    }
  })

  it('types params from the pattern and the prefixes', () => {
    const showUser: Handler<'/users/:id'> = (ctx) => {
      expectTypeOf(ctx.params).toEqualTypeOf<{ id: string }>()
    }
    const loadUser: Middleware<'/users/:id'> = (ctx, next) => {
      expectTypeOf(ctx.params).toEqualTypeOf<{ id: string }>()
      return next()
    }

    new Routes()
      .get('/users/:id', layer('any'), loadUser, showUser)
      .get('/static', (ctx) => {
        // @ts-expect-error: the pattern has no parameters.
        ctx.params.id
      })
      // @ts-expect-error: the pattern has no `id`.
      .get('/posts/:post', showUser)
      .map('/orgs/:org', (org) => {
        org.use((ctx) => expectTypeOf(ctx.params).toEqualTypeOf<{ org: string }>())
        org.get('/files/*path', (ctx) => {
          expectTypeOf(ctx.params).toEqualTypeOf<{ org: string; path: string }>()
        })
      })
      .map(
        '/teams/:team',
        new Routes<RouteParams<'/teams/:team'>>().get('/:user', (ctx) => {
          expectTypeOf(ctx.params).toEqualTypeOf<{ team: string; user: string }>()
        }),
      )
  })
})
