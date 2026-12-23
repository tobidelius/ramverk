import HttpError from '../../../src/http/error.js'
import parseUrlencoded, {
  UrlencodedError,
  type UrlencodedOptions,
} from '../../../src/http/urlencoded.js'

/** Parse into ordinary objects, so results can be compared with literals. */
function parse(input: string, options?: UrlencodedOptions): unknown {
  return JSON.parse(JSON.stringify(parseUrlencoded(input, options)))
}

function parseError(input: string, options?: UrlencodedOptions): UrlencodedError {
  try {
    parseUrlencoded(input, options)
  } catch (error) {
    if (error instanceof UrlencodedError) return error
    throw error
  }
  throw new Error(`Expected "${input}" to be refused`)
}

describe('parseUrlencoded', () => {
  it.each([
    ['', {}],
    ['a=1&b=2', { a: '1', b: '2' }],
    ['a=1&a=2', { a: '2' }],
    ['a=', { a: '' }],
    ['a', { a: null }],
    ['a=b=c', { a: 'b=c' }],
    ['&&a=1&', { a: '1' }],
    ['a=1& b=2', { a: '1', b: '2' }],
    ['=1', {}],
  ])('parses flat parameters in %j', (input, expected) => {
    expect(parse(input)).toEqual(expected)
  })

  it.each([
    ['a=x+y%20z', { a: 'x y z' }],
    ['a=1%2B1', { a: '1+1' }],
    ['a=1%262%3D3', { a: '1&2=3' }],
    ['n%C3%A4mn=%C3%85sa', { nämn: 'Åsa' }],
    ['a%5Bb%5D=1', { a: { b: '1' } }],
  ])('decodes %j', (input, expected) => {
    expect(parse(input)).toEqual(expected)
  })

  it.each([
    ['a[b]=1&a[c]=2', { a: { b: '1', c: '2' } }],
    ['a[b][c]=1', { a: { b: { c: '1' } } }],
    ['a[0]=x', { a: { 0: 'x' } }],
    ['a[]=1&a[]=2', { a: ['1', '2'] }],
    ['a[b][]=1&a[b][]=2', { a: { b: ['1', '2'] } }],
    ['a[][]=1', { a: [['1']] }],
    ['a&a[]=1', { a: ['1'] }],
  ])('expands nested names in %j', (input, expected) => {
    expect(parse(input)).toEqual(expected)
  })

  it('drops nulls from arrays', () => {
    expect(parse('a[]')).toEqual({ a: [] })
    expect(parse('a[]&a[]=1')).toEqual({ a: ['1'] })
  })

  it.each([
    ['a[][x]=1&a[][y]=2', { a: [{ x: '1', y: '2' }] }],
    ['a[][x]=1&a[][y]=2&a[][x]=3', { a: [{ x: '1', y: '2' }, { x: '3' }] }],
    ['a[][x][y]=1&a[][x][z]=2', { a: [{ x: { y: '1', z: '2' } }] }],
    ['a[][x][y]=1&a[][x][y]=2', { a: [{ x: { y: '1' } }, { x: { y: '2' } }] }],
    ['a[][x][]=1&a[][x][]=2', { a: [{ x: ['1', '2'] }] }],
  ])('starts a new object in an array when a name repeats in %j', (input, expected) => {
    expect(parse(input)).toEqual(expected)
  })

  it.each([
    ['a[=1', { 'a[': '1' }],
    ['a[b=1', { a: { '[b': '1' } }],
    ['[]=1', { '[]': '1' }],
    ['[a]=1', { '[a]': '1' }],
  ])('keeps malformed brackets in %j', (input, expected) => {
    expect(parse(input)).toEqual(expected)
  })

  it('stores names of Object.prototype members as ordinary keys', () => {
    const params = parseUrlencoded('__proto__[polluted]=1&a[__proto__][polluted]=1&constructor=x')

    expect(Object.getPrototypeOf(params)).toBeNull()
    expect(Object.keys(params)).toEqual(['__proto__', 'a', 'constructor'])
    expect(({} as Record<string, unknown>).polluted).toBeUndefined()
  })

  describe('errors', () => {
    it('is a client error', () => {
      const error = parseError('a=%')

      expect(error).toBeInstanceOf(HttpError)
      expect(error.name).toBe('UrlencodedError')
      expect(error.status).toBe(400)
      expect(error.expose).toBe(true)
    })

    it.each(['a=%', 'a=%zz', '%=1', 'a=%FF', 'a=%C3'])(
      'refuses invalid encoding in %j',
      (input) => {
        expect(parseError(input).code).toBe('encoding')
      },
    )

    it.each([
      ['a=1&a[]=2', 'Expected parameter "a" to be an array'],
      ['a[b]=1&a[]=2', 'Expected parameter "a" to be an array'],
      ['a=1&a[b]=2', 'Expected parameter "a" to be an object'],
      ['a[]=1&a[b]=2', 'Expected parameter "a" to be an object'],
    ])('refuses conflicting types in %j', (input, message) => {
      expect(parseError(input)).toMatchObject({ code: 'type', message })
    })
  })

  describe('limits', () => {
    it('limits the size in bytes, not characters', () => {
      expect(parse('a=å', { maxSize: 4 })).toEqual({ a: 'å' })
      expect(parseError('a=å', { maxSize: 3 }).code).toBe('limit')
    })

    it('limits the number of parameters', () => {
      expect(parse('a=1&b=2', { maxParams: 2 })).toEqual({ a: '1', b: '2' })
      expect(parseError('a=1&b=2&c=3', { maxParams: 2 }).code).toBe('limit')
    })

    it.each([Number.POSITIVE_INFINITY, 2 ** 32 - 1])('can be raised to %d', (limit) => {
      const options = { maxSize: limit, maxParams: limit, maxDepth: limit }

      expect(parse('a[b]=1&c=2', options)).toEqual({ a: { b: '1' }, c: '2' })
    })

    it('limits the depth of names', () => {
      expect(parse('a[b][c]=1', { maxDepth: 3 })).toEqual({ a: { b: { c: '1' } } })
      expect(parseError('a[b][c][d]=1', { maxDepth: 3 }).code).toBe('limit')
      expect(parseError('a[][b][c]=1', { maxDepth: 2 }).code).toBe('limit')
    })

    it('has defaults', () => {
      const params = (count: number) => Array(count).fill('a=1').join('&')
      const nested = (levels: number) => `a${'[b]'.repeat(levels - 1)}=1`

      expect(() => parseUrlencoded(params(4096))).not.toThrow()
      expect(parseError(params(4097)).code).toBe('limit')
      expect(() => parseUrlencoded(nested(32))).not.toThrow()
      expect(parseError(nested(33)).code).toBe('limit')
      expect(() => parseUrlencoded(`a=${'x'.repeat(4 * 1024 * 1024 - 2)}`)).not.toThrow()
      expect(parseError(`a=${'x'.repeat(4 * 1024 * 1024 - 1)}`).code).toBe('limit')
    })
  })
})
