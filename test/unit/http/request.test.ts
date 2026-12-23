import Request, { isValidHost, type RequestOptions } from '../../../src/http/request.js'
import { UrlencodedError } from '../../../src/http/urlencoded.js'
import { rawRequest, type RawRequestOptions } from '../../support/http.js'

function createRequest(raw: RawRequestOptions = {}, options?: RequestOptions): Request {
  return new Request(rawRequest(raw), options)
}

function withHost(host: string, options?: RequestOptions): Request {
  return createRequest({ headers: { host } }, options)
}

describe('Request', () => {
  it('exposes the raw request, method and headers', () => {
    const raw = rawRequest({ method: 'POST', headers: { accept: 'text/html' } })
    const request = new Request(raw)

    expect(request.raw).toBe(raw)
    expect(request.method).toBe('POST')
    expect(request.headers).toEqual({ accept: 'text/html' })
  })

  it('has an empty body until it has been read', () => {
    expect(Object.keys(createRequest().body)).toEqual([])
  })

  describe('get', () => {
    it('is case-insensitive', () => {
      const request = createRequest({ headers: { 'content-type': 'text/plain' } })

      expect(request.get('Content-Type')).toBe('text/plain')
      expect(request.get('accept')).toBeUndefined()
    })

    it('joins headers that are lists', () => {
      const request = createRequest({ headers: { 'set-cookie': ['a=1', 'b=2'] } })

      expect(request.get('set-cookie')).toBe('a=1, b=2')
    })

    it('does not return inherited members', () => {
      expect(createRequest().get('constructor')).toBeUndefined()
    })
  })

  describe('path, pathname and query', () => {
    it.each([
      ['/', '/', '/'],
      ['/posts?page=2', '/posts?page=2', '/posts'],
      ['/a%20b', '/a%20b', '/a%20b'],
      ['/a?b?c', '/a?b?c', '/a'],
      ['//evil.com/a', '//evil.com/a', '//evil.com/a'],
      ['http://example.com', '/', '/'],
      ['http://example.com?page=2', '/?page=2', '/'],
      ['HTTPS://example.com/posts?page=2', '/posts?page=2', '/posts'],
      ['*', '*', '*'],
    ])('splits target %j', (url, path, pathname) => {
      const request = createRequest({ url })

      expect(request.path).toBe(path)
      expect(request.pathname).toBe(pathname)
    })

    it('parses the query string once', () => {
      const request = createRequest({ url: '/posts?page=2&tags[]=a&tags[]=b' })

      expect(request.query.page).toBe('2')
      expect(request.query.tags).toEqual(['a', 'b'])
      expect(request.query).toBe(request.query)
    })

    it.each(['/posts', '/posts?', '*'])('has an empty query for %j', (url) => {
      expect(Object.keys(createRequest({ url }).query)).toEqual([])
    })

    it('throws for a malformed query, but only when it is read', () => {
      const request = createRequest({ url: '/posts?a=%' })

      expect(request.pathname).toBe('/posts')
      expect(() => request.query).toThrow(UrlencodedError)
    })

    it('applies the urlencoded limits', () => {
      const request = createRequest({ url: '/?a=1&b=2' }, { urlencoded: { maxParams: 1 } })

      expect(() => request.query).toThrow(UrlencodedError)
    })
  })

  describe('host', () => {
    it.each([
      ['WWW.Example.com:3000', 'www.example.com:3000', 'www.example.com'],
      ['example.com', 'example.com', 'example.com'],
      ['[::1]:3000', '[::1]:3000', '[::1]'],
      ['[::1]', '[::1]', '[::1]'],
    ])('reads host and hostname from %j', (header, host, hostname) => {
      const request = withHost(header)

      expect(request.host).toBe(host)
      expect(request.hostname).toBe(hostname)
    })

    it('prefers the host of an absolute target', () => {
      const request = createRequest({
        url: 'http://Target.com:8080/',
        headers: { host: 'header.com' },
      })

      expect(request.host).toBe('target.com:8080')
    })

    it('uses the authority of HTTP/2 requests', () => {
      expect(createRequest({ headers: { ':authority': 'Example.com' } }).host).toBe('example.com')
    })

    it.each(['', 'example.com', 'a_b.example.com.:3000', '127.0.0.1', '[::1]:80', 'xn--4ca.se'])(
      'accepts %j as valid',
      (host) => {
        expect(isValidHost(host)).toBe(true)
      },
    )

    it.each(['a"><b', 'a b', 'user@example.com', 'a/b', 'a?b', 'a:b', '[::1', 'å.se', 'a\n'])(
      'does not accept %j as valid',
      (host) => {
        expect(isValidHost(host)).toBe(false)
      },
    )

    it('is empty without a host header', () => {
      const request = createRequest({ headers: {} })

      expect(request.host).toBe('')
      expect(request.hostname).toBe('')
      expect(request.domain).toBeUndefined()
      expect(request.subdomain).toBe('')
    })
  })

  describe('domain and subdomain', () => {
    it.each([
      ['example.com', 1, 'example.com', ''],
      ['www.example.com:3000', 1, 'example.com', 'www'],
      ['api.staging.example.com', 1, 'example.com', 'api.staging'],
      ['www.example.co.uk', 2, 'example.co.uk', 'www'],
      ['localhost', 1, 'localhost', ''],
      ['127.0.0.1:3000', 1, undefined, ''],
      ['[::1]:3000', 1, undefined, ''],
    ])('splits %j with tldLength %d', (host, tldLength, domain, subdomain) => {
      const request = withHost(host, { tldLength })

      expect(request.domain).toBe(domain)
      expect(request.subdomain).toBe(subdomain)
    })

    it('follows changes to tldLength', () => {
      const request = withHost('www.example.co.uk')
      expect(request.domain).toBe('co.uk')
      expect(request.subdomain).toBe('www.example')

      request.tldLength = 2

      expect(request.domain).toBe('example.co.uk')
      expect(request.subdomain).toBe('www')
    })
  })

  describe('protocol', () => {
    it('follows the connection', () => {
      const plain = createRequest()
      const encrypted = createRequest({ encrypted: true })

      expect(plain.protocol).toBe('http')
      expect(plain.secure).toBe(false)
      expect(encrypted.protocol).toBe('https')
      expect(encrypted.secure).toBe(true)
    })
  })

  describe('forwarded headers', () => {
    const headers = {
      host: 'internal:3000',
      'x-forwarded-host': 'fake.com, Example.com',
      'x-forwarded-proto': 'http, HTTPS',
    }

    it('are ignored by default', () => {
      const request = createRequest({ headers })

      expect(request.host).toBe('internal:3000')
      expect(request.protocol).toBe('http')
    })

    it('use the value from the nearest proxy when trusted', () => {
      const request = createRequest({ headers }, { trustProxy: true })

      expect(request.host).toBe('example.com')
      expect(request.protocol).toBe('https')
    })

    it('take precedence over the host of an absolute target when trusted', () => {
      const request = createRequest({ url: 'http://target.com/', headers }, { trustProxy: true })

      expect(request.host).toBe('example.com')
    })

    it.each(['', 'ftp'])('fall back to the connection for protocol %j', (proto) => {
      const request = createRequest(
        { headers: { host: 'example.com', 'x-forwarded-proto': proto }, encrypted: true },
        { trustProxy: true },
      )

      expect(request.host).toBe('example.com')
      expect(request.protocol).toBe('https')
    })
  })

  describe('url', () => {
    it.each([
      ['/posts?page=2', 'https://example.com:3000/posts?page=2'],
      ['http://other.com', 'https://other.com/'],
      ['*', 'https://example.com:3000'],
    ])('is absolute for target %j', (url, expected) => {
      const request = createRequest({
        url,
        headers: { host: 'example.com:3000' },
        encrypted: true,
      })

      expect(request.url).toBe(expected)
    })
  })
})
