import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Application from '../../src/application.js'
import { createContext } from '../support/http.js'

describe('render', () => {
  let views: string
  let app: Application

  beforeEach(() => {
    views = mkdtempSync(join(tmpdir(), 'ramverk-views-'))
    app = new Application().set('views.paths', [views])
    write('hello', 'Hello <%= name %>')
    write('main', '[<%- body %>]')
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    rmSync(views, { recursive: true, force: true })
  })

  const write = (name: string, content: string) =>
    writeFileSync(join(views, `${name}.ejs`), content)

  it.each([
    ['development', false],
    ['test', true],
    ['production', true],
  ])('has the documented defaults in %s', (env, cache) => {
    vi.stubEnv('NODE_ENV', env)
    const app = new Application()

    expect(app.get('views.paths')).toEqual(['views'])
    expect(app.get('views.layout')).toBe(false)
    expect(app.get('views.cache')).toBe(cache)
  })

  describe('app.render', () => {
    it('returns the text, with the default layout unless told otherwise', () => {
      expect(app.render('hello', { name: '<Ada>' })).toBe('Hello &lt;Ada&gt;')

      app.set('views.layout', 'main')

      expect(app.render('hello', { name: 'Ada' })).toBe('[Hello Ada]')
      expect(app.render('hello', { name: 'Ada' }, { layout: false })).toBe('Hello Ada')
    })

    it.each([
      [true, 'Hello Ada'],
      [false, 'Bye Ada'],
    ])('after boot, with cache %j, shows %j for a changed template', async (cache, expected) => {
      await app.set('views.cache', cache).boot()
      app.render('hello', { name: 'Ada' })

      write('hello', 'Bye <%= name %>')

      expect(app.render('hello', { name: 'Ada' })).toBe(expected)
    })
  })

  describe('ctx.render', () => {
    it('sends HTML, with ctx available in the template and its layout', () => {
      write('page', "<% layout('nav') %><%= ctx.request.pathname %>")
      write('nav', '<%= ctx.request.method %> <%- body %>')
      const ctx = createContext({ url: '/a?b' }, app)

      ctx.render('page')

      expect(ctx.response.body).toBe('GET /a')
      expect(ctx.response.get('content-type')).toBe('text/html; charset=utf-8')
    })

    it.each([
      ['feed.xml', 'application/xml'],
      ['mail.txt', 'text/plain; charset=utf-8'],
      ['page.ejs', 'text/html; charset=utf-8'],
      ['v1.constructor', 'text/html; charset=utf-8'],
    ])('sends %s as %s', (name, type) => {
      write(name.replace(/\.ejs$/, ''), 'a')
      const ctx = createContext({}, app)

      ctx.render(name)

      expect(ctx.response.get('content-type')).toBe(type)
    })

    it('leaves the response as it was when the template fails', () => {
      const ctx = createContext({}, app)
      ctx.response.body = 'before'

      expect(() => ctx.render('hello')).toThrow('name is not defined')
      expect(() => ctx.render('missing')).toThrow('was not found')
      expect(ctx.response.body).toBe('before')
      expect(ctx.response.has('content-type')).toBe(false)
    })
  })
})
