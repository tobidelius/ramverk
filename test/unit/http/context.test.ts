import Application from '../../../src/application.js'
import Context, { state } from '../../../src/http/context.js'
import { UrlencodedError } from '../../../src/http/urlencoded.js'
import { createContext, rawRequest, rawResponse, withoutRoute } from '../../support/http.js'

describe('Context', () => {
  it('holds the app and wraps the raw request and response', () => {
    const app = new Application()
    const req = rawRequest()
    const res = rawResponse()
    const ctx = new Context(app, req, res, withoutRoute)

    expect(ctx.app).toBe(app)
    expect(ctx.request.raw).toBe(req)
    expect(ctx.response.raw).toBe(res)
  })

  it('interprets the request with the http config of the app', () => {
    const app = new Application().set('http.tldLength', 2).set('http.trustProxy', true)
    const headers = { host: 'internal', 'x-forwarded-host': 'www.example.co.uk' }
    const ctx = createContext({ headers }, app)

    expect(ctx.request.domain).toBe('example.co.uk')
    expect(ctx.request.subdomain).toBe('www')
  })

  it.each([
    ['http.urlencoded.maxSize', 6],
    ['http.urlencoded.maxParams', 1],
    ['http.urlencoded.maxDepth', 1],
  ] as const)('applies %s to the query string', (key, limit) => {
    const url = '/?a[b]=1&c=2'
    expect(() => createContext({ url }).request.query).not.toThrow()

    const ctx = createContext({ url }, new Application().set(key, limit))

    expect(() => ctx.request.query).toThrow(UrlencodedError)
  })

  it('keeps state separate for each request', () => {
    const user = state<string>('user')
    const flash = state('flash', () => [] as string[])
    const first = createContext()
    const second = createContext()

    first.set(user, 'ada').get(flash).push('Saved')

    expect(first.get(user)).toBe('ada')
    expect(first.get(flash)).toEqual(['Saved'])
    expect(second.has(user)).toBe(false)
    expect(() => second.get(user)).toThrow('Key "user" has not been set.')
    expect(second.get(flash)).toEqual([])
  })

  it('does not mix state with the config of the app', () => {
    const app = new Application()
    const trustProxy = state<string>('http.trustProxy')
    const ctx = createContext({}, app)

    ctx.set(trustProxy, 'state')

    expect(app.get('http.trustProxy')).toBe(false)
  })

  describe('redirect', () => {
    it('sets the location and a temporary status, and removes the body', () => {
      const ctx = createContext()
      ctx.response.set('content-type', 'text/html').set('x-name', 'a').body = 'page'

      ctx.redirect('/login')

      expect(ctx.response.status).toBe(302)
      expect(ctx.response.body).toBeNull()
      expect(ctx.response.headers).toEqual({ location: '/login', 'x-name': 'a' })
    })

    it.each([301, 302, 303, 307, 308] as const)('accepts status %d', (status) => {
      const ctx = createContext()

      ctx.redirect('/', status)
      expect(ctx.response.status).toBe(status)

      ctx.redirect('/', { status })
      expect(ctx.response.status).toBe(status)
    })

    it.each([200, 300, 304, 404])('refuses status %d', (status) => {
      const ctx = createContext()

      expect(() => ctx.redirect('/', status as 302)).toThrow(RangeError)
      expect(ctx.response.has('location')).toBe(false)
    })

    it.each([
      ['/a?b=c&d#e', '/a?b=c&d#e'],
      ['/å 😀', '/%C3%A5%20%F0%9F%98%80'],
      ['/%C3%A5', '/%C3%A5'],
      ['/a\r\nx-evil: 1', '/a%0D%0Ax-evil:%201'],
      [new URL('https://example.com/å'), 'https://example.com/%C3%A5'],
    ])('sends %j as %j', (location, expected) => {
      const ctx = createContext()

      ctx.redirect(location)

      expect(ctx.response.get('location')).toBe(expected)
    })

    it.each([
      '',
      'page',
      '../a',
      '?a=//evil.com',
      '#a',
      '/a//evil.com',
      'http://example.com/',
      'https://EXAMPLE.com:443/a',
      'https://example.com:8080/',
      ' //evil.com',
    ])('accepts %j', (location) => {
      expect(() => createContext().redirect(location)).not.toThrow()
    })

    it.each([
      'https://evil.com/',
      'https://www.example.com/',
      'https://example.com.evil.com/',
      'https://example.com@evil.com/',
      '//evil.com',
      '///evil.com',
      '/\\evil.com',
      '\\\\evil.com',
      'http:evil.com',
      'https:evil.com',
      'https:/evil.com',
      'javascript:alert(1)',
      'data:text/html,a',
      'https://',
    ])('refuses %j, unless it is external', (location) => {
      const ctx = createContext()

      expect(() => ctx.redirect(location)).toThrow('leaves the site')
      expect(ctx.response.has('location')).toBe(false)
      expect(ctx.response.status).toBe(200)

      ctx.redirect(location, { external: true })
      expect(ctx.response.get('location')).toBe(location)
    })

    it.each([
      ['localhost:3000', 'http://localhost:5173/a'],
      ['[::1]:3000', 'http://[::1]/a'],
    ])('ignores the port of host %j', (host, location) => {
      const ctx = createContext({ headers: { host } })

      expect(() => ctx.redirect(location)).not.toThrow()
      expect(() => ctx.redirect('http://127.0.0.1:3000/a')).toThrow('leaves the site')
    })

    it('accepts paths, but no hosts, when the request has none', () => {
      const ctx = createContext({ headers: {} })

      expect(() => ctx.redirect('/a')).not.toThrow()
      expect(() => ctx.redirect('http://example.com/')).toThrow('leaves the site')
    })
  })
})
