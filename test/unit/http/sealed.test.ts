import Application from '../../../src/application.js'
import type Cookies from '../../../src/http/cookies.js'
import { createContext } from '../../support/http.js'

const SECRET = 'a'.repeat(32)
const OTHER = 'b'.repeat(32)

/**
 * Cookies of a request that sends `cookie`, in an app with `secret`.
 */
function cookies(cookie = '', secret: string | string[] = SECRET): Cookies {
  return createContext(
    { headers: { cookie } },
    new Application().set('http.cookies.secret', secret),
  ).cookies
}

describe.each(['signed', 'encrypted'] as const)('Cookies.%s', (kind) => {
  /**
   * Seal a value, and get it the way the client sends it back.
   */
  function sealed(value: string, options = {}, secret: string | string[] = SECRET): string {
    const jar = cookies('', secret)
    jar[kind].set('a', value, options)
    return jar.get('a') ?? ''
  }

  afterEach(() => {
    vi.useRealTimers()
  })

  it.each(['1', '', 'å; "b".c', '.', 'x'.repeat(2000)])('reads back %j', (value) => {
    const jar = cookies(`a=${sealed(value)}`)

    expect(jar[kind].get('a')).toBe(value)
    expect(jar[kind].has('a')).toBe(true)
  })

  it('makes changes visible right away', () => {
    const jar = cookies()

    expect(jar[kind].set('a', '1').get('a')).toBe('1')
    expect(jar[kind].delete('a').has('a')).toBe(false)
  })

  it('passes options on to the cookie', () => {
    const ctx = createContext({}, new Application().set('http.cookies.secret', SECRET))

    ctx.cookies[kind].set('a', '1', { path: '/b', sameSite: 'strict' })

    expect(ctx.response.get('set-cookie')).toEqual([
      expect.stringMatching(/^a=[\w.-]+; Path=\/b; HttpOnly; SameSite=Strict$/),
    ])
  })

  it('refuses a value where any character is changed', () => {
    const value = sealed('hello')

    for (let i = 0; i < value.length; i++) {
      // Flips the highest bit, since the lowest ones can be padding.
      const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'
      const position = alphabet.indexOf(value.charAt(i))
      const changed = position === -1 ? 'A' : alphabet.charAt(position ^ 32)
      const jar = cookies(`a=${value.slice(0, i)}${changed}${value.slice(i + 1)}`)
      expect(jar[kind].get('a')).toBeUndefined()
    }
  })

  it.each(['', '1', '.', 'a.b', 'x'.repeat(100)])('refuses %j', (value) => {
    const jar = cookies(`a=${value}`)

    expect(jar[kind].get('a')).toBeUndefined()
    expect(jar[kind].has('a')).toBe(false)
  })

  it('refuses the value of another cookie', () => {
    expect(cookies(`b=${sealed('1')}`)[kind].get('b')).toBeUndefined()
  })

  it('refuses a value of the other kind', () => {
    const other = kind === 'signed' ? 'encrypted' : 'signed'

    expect(cookies(`a=${sealed('1')}`)[other].get('a')).toBeUndefined()
  })

  it('opens values from old secrets, but seals with the first', () => {
    const old = sealed('1', {}, OTHER)

    expect(cookies(`a=${old}`)[kind].get('a')).toBeUndefined()
    expect(cookies(`a=${old}`, [SECRET, OTHER])[kind].get('a')).toBe('1')
    expect(cookies(`a=${sealed('1', {}, [SECRET, OTHER])}`)[kind].get('a')).toBe('1')
  })

  it.each([{ maxAge: 60 }, { expires: new Date(60_000) }, { maxAge: 60, expires: new Date(1) }])(
    'refuses expired values with %j',
    (options) => {
      vi.useFakeTimers({ now: 0 })
      const jar = cookies(`a=${sealed('1', options)}`)

      vi.setSystemTime(59_999)
      expect(jar[kind].get('a')).toBe('1')
      vi.setSystemTime(60_000)
      expect(jar[kind].get('a')).toBeUndefined()
    },
  )

  it('needs a secret, unlike plain cookies', () => {
    const jar = createContext().cookies

    expect(() => jar.set('a', '1')).not.toThrow()
    expect(() => jar[kind]).toThrow('Key "http.cookies.secret" has not been set.')
  })
})

describe('Cookies.encrypted', () => {
  it('hides the value, and never gives the same result twice', () => {
    const jar = cookies()
    const first = jar.encrypted.set('a', 'hello').has('a') && jar.get('a')
    const second = jar.encrypted.set('a', 'hello').has('a') && jar.get('a')

    expect(first).not.toBe(second)
    expect(Buffer.from(String(first), 'base64url').includes('hello')).toBe(false)
  })
})
