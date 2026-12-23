import parseBody from '../../../src/http/body.js'
import type { MultipartOptions } from '../../../src/http/multipart.js'
import Request from '../../../src/http/request.js'
import { rawRequest } from '../../support/http.js'

const FORM = 'application/x-www-form-urlencoded'
const JSON_TYPE = 'application/json'
const LIMITS = {
  maxSize: 1000,
  maxParams: 10,
  maxDepth: 5,
  maxFileSize: 1000,
  maxFiles: 2,
  maxMultipartSize: 20_000,
}

function createRequest(headers: Record<string, string>, ...chunks: (string | Buffer)[]): Request {
  const raw = rawRequest({ method: 'POST', headers })
  for (const chunk of chunks) raw.push(chunk)
  raw.push(null)
  return new Request(raw)
}

function parse(type: string, body: string | Buffer, options: Partial<MultipartOptions> = {}) {
  return parseBody(createRequest({ 'content-type': type }, body), {
    ...LIMITS,
    ...options,
  })
}

/** Turn into ordinary objects, so results can be compared with literals. */
function plain(value: unknown): unknown {
  return JSON.parse(JSON.stringify(value))
}

describe('parseBody', () => {
  it.each([FORM, `${FORM}; charset=UTF-8`, FORM.toUpperCase()])('parses %s', async (type) => {
    expect(plain(await parse(type, 'user[name]=%C3%85sa+B&tags[]=a'))).toEqual({
      user: { name: 'Åsa B' },
      tags: ['a'],
    })
  })

  it.each([JSON_TYPE, 'application/json;charset=utf-8', 'application/vnd.api+json'])(
    'parses %s',
    async (type) => {
      const value = { name: 'Åsa', age: 36, admin: false, none: null, tags: [{ id: 1 }] }

      expect(plain(await parse(type, JSON.stringify(value)))).toEqual(value)
    },
  )

  it('joins characters that are split between chunks', async () => {
    const bytes = Buffer.from('{"a":"å"}')
    const request = createRequest(
      { 'content-type': JSON_TYPE },
      bytes.subarray(0, 7),
      bytes.subarray(7),
    )

    const body = await parseBody(request, { ...LIMITS, maxSize: 100 })

    expect(body.a).toBe('å')
  })

  it.each([
    ['[1,{"a":2}]', [1, { a: 2 }]],
    ['"text"', 'text'],
    ['0', 0],
    ['null', null],
  ])('stores JSON %s under _json', async (json, expected) => {
    expect(plain(await parse(JSON_TYPE, json))).toEqual({ _json: expected })
  })

  it('creates JSON objects without a prototype', async () => {
    const body = await parse(JSON_TYPE, '{"a":{},"__proto__":{"polluted":true}}')

    expect(Object.getPrototypeOf(body)).toBeNull()
    expect(Object.getPrototypeOf(body.a)).toBeNull()
    expect(Object.keys(body)).toEqual(['a', '__proto__'])
    expect(body.polluted).toBeUndefined()
  })

  it.each([FORM, JSON_TYPE])('gives an empty result for an empty %s body', async (type) => {
    expect(Object.keys(await parse(type, ''))).toEqual([])
  })

  it.each(['text/plain', 'multipart/mixed; boundary=x', 'application/jsonp', ''])(
    'leaves type %j unread',
    async (type) => {
      const request = createRequest({ 'content-type': type }, 'a=1')

      const body = await parseBody(request, { ...LIMITS, maxSize: 1 })

      expect(Object.keys(body)).toEqual([])
      expect(String(await request.raw.toArray())).toBe('a=1')
    },
  )

  it('allows a body of exactly the maximum size', async () => {
    expect((await parse(FORM, 'a=å', { maxSize: 4 })).a).toBe('å')
    await expect(parse(FORM, 'a=å', { maxSize: 3 })).rejects.toMatchObject({ status: 413 })
  })

  it('refuses a content-length above the limit without reading', async () => {
    const request = createRequest({ 'content-type': JSON_TYPE, 'content-length': '101' }, '{}')

    await expect(parseBody(request, { ...LIMITS, maxSize: 100 })).rejects.toMatchObject({
      status: 413,
    })
    expect(request.raw.readableDidRead).toBe(false)
  })

  it('refuses compressed bodies', async () => {
    const request = createRequest({ 'content-type': JSON_TYPE, 'content-encoding': 'gzip' }, '{}')

    await expect(parseBody(request, { ...LIMITS, maxSize: 100 })).rejects.toMatchObject({
      status: 415,
    })
  })

  it.each([
    ['malformed JSON', JSON_TYPE, '{"a":'],
    ['too deeply nested JSON', JSON_TYPE, '['.repeat(500_000) + ']'.repeat(500_000)],
    ['invalid UTF-8 in JSON', JSON_TYPE, Buffer.from([0x22, 0xff, 0x22])],
  ])('refuses %s', async (_name, type, body) => {
    await expect(parse(type, body, { maxSize: 1_000_000 })).rejects.toMatchObject({
      status: 400,
      message: 'Request body is not valid JSON',
    })
  })

  it('refuses invalid UTF-8 in forms', async () => {
    await expect(parse(FORM, Buffer.from([0x61, 0x3d, 0xff]))).rejects.toMatchObject({
      status: 400,
      code: 'encoding',
    })
  })
})
