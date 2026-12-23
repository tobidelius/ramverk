import { createEtag, isFresh } from '../../../src/http/cache.js'
import { createContext } from '../../support/http.js'

const DATE = 'Thu, 01 Jan 2026 00:00:00 GMT'
const LATER = 'Thu, 01 Jan 2026 00:00:01 GMT'

function fresh(sent: object, set: Record<string, string>, method = 'GET', status = 200): boolean {
  const { request, response } = createContext({ method, headers: { ...sent } })
  response.status = status
  for (const [name, value] of Object.entries(set)) response.set(name, value)
  return isFresh(request, response)
}

describe('isFresh', () => {
  it.each([
    ['"a"', '"a"', true],
    ['W/"a"', '"a"', true],
    ['"a"', 'W/"a"', true],
    ['"b", W/"a"', '"a"', true],
    ['"b,a"', '"b,a"', true],
    ['*', '"a"', true],
    ['"b"', '"a"', false],
    ['"A"', '"a"', false],
    ['a', '"a"', false],
    ['', '"a"', false],
  ])('with if-none-match %j and etag %j is %j', (known, etag, expected) => {
    expect(fresh({ 'if-none-match': known }, { etag })).toBe(expected)
  })

  it.each([
    [DATE, DATE, true],
    [LATER, DATE, true],
    [DATE, LATER, false],
    ['invalid', DATE, false],
    [DATE, 'invalid', false],
  ])('with if-modified-since %j and last-modified %j is %j', (since, modified, expected) => {
    expect(fresh({ 'if-modified-since': since }, { 'last-modified': modified })).toBe(expected)
  })

  it('ignores the date when the client sent an etag', () => {
    const sent = { 'if-none-match': '"b"', 'if-modified-since': DATE }

    expect(fresh(sent, { etag: '"a"', 'last-modified': DATE })).toBe(false)
    expect(fresh(sent, { 'last-modified': DATE })).toBe(false)
  })

  it('is false when either side has nothing to compare', () => {
    expect(fresh({}, { etag: '"a"', 'last-modified': DATE })).toBe(false)
    expect(fresh({ 'if-none-match': '"a"' }, {})).toBe(false)
    expect(fresh({ 'if-modified-since': DATE }, {})).toBe(false)
  })

  it.each([
    ['HEAD', 200, true],
    ['GET', 204, true],
    ['POST', 200, false],
    ['GET', 404, false],
    ['GET', 302, false],
  ])('for %s with status %d is %j', (method, status, expected) => {
    expect(fresh({ 'if-none-match': '"a"' }, { etag: '"a"' }, method, status)).toBe(expected)
  })
})

describe('createEtag', () => {
  it('depends only on the content', () => {
    expect(createEtag('å')).toMatch(/^W\/"[\w-]{43}"$/)
    expect(createEtag('å')).toBe(createEtag(Buffer.from('å')))
    expect(createEtag('a')).not.toBe(createEtag('b'))
  })
})
