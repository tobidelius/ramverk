import Application from '../../../src/application.js'
import Context, { state } from '../../../src/http/context.js'
import { UrlencodedError } from '../../../src/http/urlencoded.js'
import { createContext, rawRequest, rawResponse } from '../../support/http.js'

describe('Context', () => {
  it('holds the app and wraps the raw request and response', () => {
    const app = new Application()
    const req = rawRequest()
    const res = rawResponse()
    const ctx = new Context(app, req, res)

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
})
