import { once } from 'node:events'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import {
  createServer,
  request,
  type IncomingMessage,
  type OutgoingHttpHeaders,
  type Server,
} from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import Application from '../../../src/application.js'
import { serveStatic, type StaticOptions } from '../../../src/middleware/serve-static.js'

const MODIFIED = new Date('2026-01-01T00:00:00Z')

describe('serveStatic', () => {
  let parent: string
  let root: string
  let server: Server | undefined

  beforeAll(() => {
    parent = mkdtempSync(join(tmpdir(), 'ramverk-test-'))
    root = join(parent, 'public')
    for (const path of ['public/docs', 'public/empty', 'public/.git', 'public-other']) {
      mkdirSync(join(parent, path), { recursive: true })
    }
    const files = {
      'secret.txt': 'secret',
      'public-other/a.txt': 'secret',
      'public/.env': 'secret',
      'public/.git/config': 'secret',
      'public/index.html': 'home',
      'public/a.txt': '0123456789',
      'public/å b.TXT': 'encoded',
      'public/100%.txt': 'percent',
      'public/data.custom': 'custom',
      'public/zero.css': '',
      'public/large.txt': '0123456789'.repeat(10_000),
      'public/docs/index.html': 'docs',
      'public/docs/page.html': 'page',
    }
    for (const [path, content] of Object.entries(files)) {
      writeFileSync(join(parent, path), content)
      utimesSync(join(parent, path), MODIFIED, MODIFIED)
    }
    symlinkSync(join(root, 'a.txt'), join(root, 'link.txt'))
  })

  afterAll(() => {
    rmSync(parent, { recursive: true, force: true })
  })

  afterEach(() => {
    server?.closeAllConnections()
    server?.close()
    server = undefined
  })

  interface Result {
    status?: number
    headers: IncomingMessage['headers']
    body: string
  }

  /**
   * Send a request without `fetch`, which would clean up the path first. Requests that aren't
   * answered with a file get `next` as body.
   */
  async function send(
    path: string,
    {
      method = 'GET',
      headers = {},
      ...options
    }: StaticOptions & { method?: string; headers?: OutgoingHttpHeaders } = {},
  ): Promise<Result> {
    server?.close()
    const app = new Application().use(serveStatic(root, options), (ctx) => {
      ctx.response.body = 'next'
    })
    server = createServer(await app.listener()).listen(0, '127.0.0.1')
    await once(server, 'listening')

    const { port } = server.address() as AddressInfo
    const req = request({ host: '127.0.0.1', port, path, method, headers }).end()
    const [res] = (await once(req, 'response')) as [IncomingMessage]
    const body = Buffer.concat(await res.toArray()).toString()
    return { status: res.statusCode, headers: res.headers, body }
  }

  it('sends a file with its headers', async () => {
    const { status, headers, body } = await send('/a.txt?query')

    expect(status).toBe(200)
    expect(body).toBe('0123456789')
    expect(headers).toMatchObject({
      'content-type': 'text/plain; charset=utf-8',
      'content-length': '10',
      'last-modified': MODIFIED.toUTCString(),
      etag: expect.stringMatching(/^"a-[\da-f]+"$/),
      'accept-ranges': 'bytes',
      'cache-control': 'private, no-cache',
      'x-content-type-options': 'nosniff',
    })
  })

  it.each([
    ['/', 'home'],
    ['/docs/', 'docs'],
    ['/docs/page.html', 'page'],
    ['//docs//page.html', 'page'],
    ['/%C3%A5%20b.TXT', 'encoded'],
    ['/100%.txt', 'percent'],
    ['/100%25.txt', 'percent'],
    ['/link.txt', '0123456789'],
    ['/zero.css', ''],
  ])('finds the file for %j', async (path, expected) => {
    const { status, body } = await send(path)

    expect(status).toBe(200)
    expect(body).toBe(expected)
  })

  it.each([
    '/missing.txt',
    '/a.txt/',
    '/a.txt/b',
    '/empty',
    '/empty/',
    `/${'a'.repeat(5000)}`,
    '/a.txt%00',
    '/.env',
    '/.git/config',
    '/%2eenv',
    '/../secret.txt',
    '/docs/../../secret.txt',
    '/%2e%2e/secret.txt',
    '/..%2fsecret.txt',
    '/..%5csecret.txt',
    '/../public-other/a.txt',
    '/docs/../a.txt',
    '/docs%2fpage.html',
  ])('leaves %j to the next middleware', async (path) => {
    expect((await send(path)).body).toBe('next')
  })

  it.each(['POST', 'DELETE', 'OPTIONS'])('leaves %s to the next middleware', async (method) => {
    expect((await send('/a.txt', { method })).body).toBe('next')
  })

  it.each([
    ['/docs?a=b', '/docs/?a=b'],
    ['//docs', '/docs/'],
    ['/docs/%2e', undefined],
  ])('redirects %j to %j', async (path, location) => {
    const { status, headers } = await send(path)

    expect(headers.location).toBe(location)
    expect(status).toBe(location ? 301 : 200)
  })

  it('sends large files, whole or in part', async () => {
    const whole = await send('/large.txt')
    expect(whole.headers['content-length']).toBe('100000')
    expect(whole.body).toBe('0123456789'.repeat(10_000))

    const part = await send('/large.txt', { headers: { range: 'bytes=70001-70003' } })
    expect(part.status).toBe(206)
    expect(part.headers['content-length']).toBe('3')
    expect(part.body).toBe('123')
  })

  it('sends only headers for HEAD', async () => {
    const { status, headers, body } = await send('/a.txt', { method: 'HEAD' })

    expect(status).toBe(200)
    expect(headers['content-length']).toBe('10')
    expect(headers['content-type']).toBe('text/plain; charset=utf-8')
    expect(body).toBe('')
  })

  it('sends a 304 when the client has the file', async () => {
    const etag = String((await send('/a.txt')).headers.etag)

    for (const headers of [
      { 'if-none-match': etag },
      { 'if-modified-since': MODIFIED.toUTCString() },
      { 'if-none-match': etag, range: 'bytes=0-1' },
    ]) {
      const response = await send('/a.txt', { headers, cacheControl: 'public, max-age=60' })
      expect(response.status).toBe(304)
      expect(response.body).toBe('')
      expect(response.headers['cache-control']).toBe('public, max-age=60')
    }
  })

  describe('ranges', () => {
    it.each([
      ['bytes=0-0', '0', '0-0'],
      ['bytes=2-4', '234', '2-4'],
      ['bytes=7-', '789', '7-9'],
      ['bytes=7-100', '789', '7-9'],
      ['bytes=-2', '89', '8-9'],
      ['bytes=-100', '0123456789', '0-9'],
    ])('sends %j', async (range, expected, position) => {
      const { status, headers, body } = await send('/a.txt', { headers: { range } })

      expect(status).toBe(206)
      expect(body).toBe(expected)
      expect(headers['content-range']).toBe(`bytes ${position}/10`)
      expect(headers['content-length']).toBe(String(expected.length))
    })

    it.each(['bytes=-', 'bytes=4-2', 'bytes=0-1,3-4', 'lines=1-2', 'bytes=a-b'])(
      'sends the whole file for %j',
      async (range) => {
        const { status, body } = await send('/a.txt', { headers: { range } })

        expect(status).toBe(200)
        expect(body).toBe('0123456789')
      },
    )

    it.each(['bytes=10-', 'bytes=10-20', 'bytes=-0'])('refuses %j', async (range) => {
      const { status, headers } = await send('/a.txt', { headers: { range } })

      expect(status).toBe(416)
      expect(headers['content-range']).toBe('bytes */10')
    })

    it('needs the file to be unchanged with if-range', async () => {
      const etag = String((await send('/a.txt')).headers.etag)
      const range = 'bytes=0-1'

      for (const [condition, status] of [
        [etag, 206],
        [MODIFIED.toUTCString(), 206],
        ['"old"', 200],
        [`W/${etag}`, 200],
      ] as const) {
        const headers = { range, 'if-range': condition }
        expect((await send('/a.txt', { headers })).status).toBe(status)
      }
    })
  })

  describe('options', () => {
    it('serves below a prefix', async () => {
      for (const prefix of ['/assets', '/assets/']) {
        expect((await send('/assets/a.txt', { prefix })).body).toBe('0123456789')
        expect((await send('/assets/', { prefix })).body).toBe('home')
        expect((await send('/assets', { prefix })).headers.location).toBe('/assets/')
        expect((await send('/a.txt', { prefix })).body).toBe('next')
        expect((await send('/assets-a.txt', { prefix })).body).toBe('next')
        expect((await send('/assets/../secret.txt', { prefix })).body).toBe('next')
      }
    })

    it('sets cache-control by path', async () => {
      const cacheControl = (path: string) => (path === 'docs/index.html' ? 'no-store' : undefined)

      expect((await send('/docs/', { cacheControl })).headers['cache-control']).toBe('no-store')
      expect((await send('/a.txt', { cacheControl })).headers['cache-control']).toBe(
        'private, no-cache',
      )
    })

    it('uses another index file, or none', async () => {
      expect((await send('/docs/', { index: 'page.html' })).body).toBe('page')
      expect((await send('/docs/', { index: false })).body).toBe('next')
      expect((await send('/docs', { index: false })).body).toBe('next')
    })

    it('can serve dotfiles, but never parent directories', async () => {
      expect((await send('/.env', { dotfiles: true })).body).toBe('secret')
      expect((await send('/../secret.txt', { dotfiles: true })).body).toBe('next')
    })

    it('adds media types', async () => {
      const type = async (options?: StaticOptions) =>
        (await send('/data.custom', options)).headers['content-type']

      expect(await type()).toBe('application/octet-stream')
      expect(await type({ types: { custom: 'text/x-custom' } })).toBe('text/x-custom')
    })

    it('accepts a URL, and refuses invalid directories and prefixes', () => {
      expect(() => serveStatic(pathToFileURL(root))).not.toThrow()
      expect(() => serveStatic(join(root, 'missing'))).toThrow('ENOENT')
      expect(() => serveStatic(join(root, 'a.txt'))).toThrow('is not a directory')
      expect(() => serveStatic(root, { prefix: 'assets' })).toThrow('must start with "/"')
    })
  })
})
