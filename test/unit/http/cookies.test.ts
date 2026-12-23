import { createServer } from 'node:http'
import { once } from 'node:events'
import type { AddressInfo } from 'node:net'
import Application from '../../../src/application.js'
import type { CookieOptions } from '../../../src/http/cookies.js'
import { createContext } from '../../support/http.js'

const withCookie = (cookie: string) => createContext({ headers: { cookie } }).cookies

describe('Cookies', () => {
  describe('reading', () => {
    it.each([
      ['a=1; b=2', 'b', '2'],
      ['a=1;b=2', 'b', '2'],
      ['a=', 'a', ''],
      ['a=b=c', 'a', 'b=c'],
      ['a="b c"', 'a', 'b c'],
      ['a=%C3%A5%3B', 'a', 'å;'],
      ['a=100%', 'a', '100%'],
      ['a=first; a=second', 'a', 'first'],
      ['junk; =x; a=1', 'a', '1'],
      ['__proto__=1', '__proto__', '1'],
    ])('reads %j', (header, name, value) => {
      const cookies = withCookie(header)

      expect(cookies.get(name)).toBe(value)
      expect(cookies.has(name)).toBe(true)
    })

    it.each(['', 'a', 'A=1', 'b=1'])('has no cookie "a" in %j', (header) => {
      const cookies = withCookie(header)

      expect(cookies.get('a')).toBeUndefined()
      expect(cookies.has('a')).toBe(false)
    })

    it('does not return inherited members', () => {
      expect(createContext().cookies.get('constructor')).toBeUndefined()
    })
  })

  describe('writing', () => {
    it('uses safe defaults and encodes the value', () => {
      const ctx = createContext()

      expect(ctx.cookies.set('a', 'å; b')).toBe(ctx.cookies)

      expect(ctx.response.get('set-cookie')).toEqual([
        'a=%C3%A5%3B%20b; Path=/; HttpOnly; SameSite=Lax',
      ])
    })

    it('sends all options', () => {
      const ctx = createContext()

      ctx.cookies.set('a', '1', {
        maxAge: 60,
        expires: new Date(0),
        path: '/admin',
        domain: 'example.com',
        secure: true,
        httpOnly: false,
        sameSite: 'strict',
      })

      expect(ctx.response.get('set-cookie')).toEqual([
        'a=1; Path=/admin; Domain=example.com; Max-Age=60; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Secure; SameSite=Strict',
      ])
    })

    it.each<[boolean, CookieOptions, boolean]>([
      [false, {}, false],
      [true, {}, true],
      [true, { secure: false }, false],
      [false, { sameSite: 'none' }, true],
    ])('with encrypted %j and %j, secure is %j', (encrypted, options, secure) => {
      const ctx = createContext({ encrypted })

      ctx.cookies.set('a', '1', options)

      expect(String(ctx.response.get('set-cookie')).includes('; Secure')).toBe(secure)
    })

    it('makes changes visible right away', () => {
      const { cookies } = createContext({ headers: { cookie: 'a=old; b=1' } })

      expect(cookies.set('a', 'å').get('a')).toBe('å')
      expect(cookies.delete('b').has('b')).toBe(false)
      expect(cookies.get('b')).toBeUndefined()
    })

    it('replaces the same cookie, but keeps others', () => {
      const ctx = createContext()
      ctx.response.append('set-cookie', 'raw=1')

      ctx.cookies.set('a', '1').set('a', '1', { path: '/b' }).set('b', '1').set('a', '2')

      expect(ctx.response.get('set-cookie')).toEqual([
        'raw=1',
        'a=1; Path=/b; HttpOnly; SameSite=Lax',
        'b=1; Path=/; HttpOnly; SameSite=Lax',
        'a=2; Path=/; HttpOnly; SameSite=Lax',
      ])
    })

    it('deletes by expiring the cookie', () => {
      const ctx = createContext()

      ctx.cookies.set('a', '1', { path: '/b' }).delete('a', { path: '/b' })

      expect(ctx.response.get('set-cookie')).toEqual([
        'a=; Path=/b; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT; HttpOnly; SameSite=Lax',
      ])
    })

    it.each<[string, CookieOptions]>([
      ['', {}],
      ['a b', {}],
      ['a=b', {}],
      ['a;b', {}],
      ['a\n', {}],
      ['a', { path: '/; Domain=evil.com' }],
      ['a', { path: 'relative' }],
      ['a', { domain: 'example.com; Secure' }],
      ['a', { maxAge: 1.5 }],
      ['a', { maxAge: Number.NaN }],
      ['a', { expires: new Date('invalid') }],
      ['a', { sameSite: 'Lax' as 'lax' }],
    ])('refuses name %j with %j', (name, options) => {
      const ctx = createContext()

      expect(() => ctx.cookies.set(name, '1', options)).toThrow(TypeError)
      expect(ctx.cookies.has(name)).toBe(false)
      expect(ctx.response.has('set-cookie')).toBe(false)
    })

    it('refuses cookies that browsers would ignore for their size', () => {
      const { cookies } = createContext()

      expect(() => cookies.set('a', 'x'.repeat(4095))).not.toThrow()
      expect(() => cookies.set('a', 'x'.repeat(4096))).toThrow(RangeError)
    })

    it('changes nothing once the headers are sent', () => {
      const ctx = createContext()
      ctx.response.raw.flushHeaders()

      expect(() => ctx.cookies.set('a', '1')).toThrow()
      expect(ctx.cookies.has('a')).toBe(false)
    })
  })

  it('reads and sends cookies over HTTP', async () => {
    const app = new Application().use((ctx) => {
      ctx.cookies.set('b', '2').set('c', '3')
      ctx.response.body = ctx.cookies.get('a') ?? null
    })
    const server = createServer(await app.listener()).listen(0, '127.0.0.1')
    await once(server, 'listening')

    try {
      const { port } = server.address() as AddressInfo
      const response = await fetch(`http://127.0.0.1:${port}`, { headers: { cookie: 'a=1' } })

      expect(await response.text()).toBe('1')
      expect(response.headers.getSetCookie()).toEqual([
        'b=2; Path=/; HttpOnly; SameSite=Lax',
        'c=3; Path=/; HttpOnly; SameSite=Lax',
      ])
    } finally {
      server.closeAllConnections()
      server.close()
    }
  })
})
