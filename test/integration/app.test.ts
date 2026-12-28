import { execFile } from 'node:child_process'
import { readdir } from 'node:fs/promises'
import { promisify } from 'node:util'
import { type AppProcess, install, type Installation, start } from '../support/process.js'

describe('an app with the built package', () => {
  let installation: Installation
  let app: AppProcess

  beforeAll(async () => {
    installation = await install()
    app = await start(installation)
  }, 60_000)

  afterAll(async () => {
    await app?.stop()
    await installation?.remove()
  })

  /**
   * Browser with cookies of its own. It doesn't follow redirects, so they can be checked.
   */
  class Browser {
    readonly cookies = new Map<string, string>()

    async send(path: string, init: RequestInit = {}): Promise<Response> {
      const headers = new Headers(init.headers)
      if (this.cookies.size > 0) {
        headers.set('cookie', Array.from(this.cookies, (cookie) => cookie.join('=')).join('; '))
      }
      const url = new URL(path, app.origin)
      const response = await fetch(url, { redirect: 'manual', ...init, headers })

      for (const cookie of response.headers.getSetCookie()) {
        const [, name = '', value = ''] = /^([^=]+)=([^;]*)/.exec(cookie) ?? []
        if (cookie.includes('Max-Age=0')) {
          this.cookies.delete(name)
        } else {
          this.cookies.set(name, value)
        }
      }
      return response
    }

    post(path: string, fields: Record<string, string> = {}): Promise<Response> {
      return this.send(path, { method: 'POST', body: new URLSearchParams(fields) })
    }

    async text(path: string): Promise<string> {
      return (await this.send(path)).text()
    }
  }

  async function login(name: string): Promise<Browser> {
    const browser = new Browser()
    await browser.post('/login', { name })
    return browser
  }

  /**
   * Create a post and get its path.
   */
  async function createPost(browser: Browser, title: string): Promise<string> {
    const response = await browser.post('/posts', { title })
    expect(response.status).toBe(303)
    return response.headers.get('location') ?? ''
  }

  describe('login', () => {
    it('sends visitors to the login page, and back once logged in', async () => {
      const browser = new Browser()

      const refused = await browser.send('/posts?page=2')
      const loginPath = refused.headers.get('location') ?? ''
      expect(refused.status).toBe(302)
      expect(loginPath).toBe('/login?return_to=%2Fposts%3Fpage%3D2')
      expect(await browser.text(loginPath)).toBe('Log in')

      const loggedIn = await browser.post(loginPath, { name: 'Ada' })
      expect(loggedIn.status).toBe(303)
      expect(loggedIn.headers.get('location')).toBe('/posts?page=2')
      expect((await browser.send('/posts?page=2')).status).toBe(200)

      await browser.post('/logout')
      expect((await browser.send('/posts')).status).toBe(302)
    })

    it('does not accept a cookie that was made up', async () => {
      const browser = await login('Ada')
      const [, signature] = (browser.cookies.get('user') ?? '').split('.')
      const value = Buffer.from('.admin').toString('base64url')
      browser.cookies.set('user', `${value}.${signature}`)

      expect((await browser.send('/posts')).status).toBe(302)
    })

    it('does not send users to another site after login', async () => {
      const response = await new Browser().post('/login?return_to=//evil.example', { name: 'Ada' })

      expect(response.status).toBe(500)
      expect(response.headers.has('location')).toBe(false)
      expect(response.headers.has('set-cookie')).toBe(false)
    })
  })

  describe('posts', () => {
    it('creates a post from a form, and updates it with JSON', async () => {
      const browser = await login('Åsa')
      const path = await createPost(browser, 'Hej & välkommen')
      expect(await browser.text(path)).toBe('Hej & välkommen by Åsa')

      const updated = await browser.send(path, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ title: 'Nytt' }),
      })

      expect(updated.status).toBe(204)
      expect(await browser.text(path)).toBe('Nytt by Åsa')
    })

    it('sends a post again only when it has changed', async () => {
      const browser = await login('Ada')
      const path = await createPost(browser, 'First')
      const etag = (await browser.send(path)).headers.get('etag') ?? ''
      const headers = { 'if-none-match': etag }

      expect((await browser.send(path, { headers })).status).toBe(304)

      await browser.send(path, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: '{"title":"Second"}',
      })
      const changed = await browser.send(path, { headers })
      expect(changed.status).toBe(200)
      expect(await changed.text()).toBe('Second by Ada')
    })

    it('explains what is wrong with the input', async () => {
      const response = await (await login('Ada')).post('/posts', { title: '' })

      expect(response.status).toBe(422)
      expect(await response.text()).toBe('Title is required')
    })

    it('keeps requests at the same time apart', async () => {
      const names = Array.from({ length: 50 }, (_, index) => `user-${index}`)

      const pages = await Promise.all(
        names.map(async (name) => {
          const browser = await login(name)
          return browser.text(await createPost(browser, `Post of ${name}`))
        }),
      )

      expect(pages).toEqual(names.map((name) => `Post of ${name} by ${name}`))
    })
  })

  it('keeps an uploaded file, serves it and cleans up after itself', async () => {
    const browser = await login('Ada')
    const path = await createPost(browser, 'With cover')
    const content = Buffer.alloc(300_000, 'ramverk')
    const body = new FormData()
    body.append('cover', new File([content], '../../cover.html', { type: 'text/html' }))

    const uploaded = await browser.send(`${path}/cover`, { method: 'POST', body })
    const cover = uploaded.headers.get('location') ?? ''
    expect(uploaded.status).toBe(303)

    const served = await browser.send(cover)
    expect(served.headers.get('content-type')).toBe('image/png')
    expect(Buffer.from(await served.arrayBuffer()).equals(content)).toBe(true)

    const part = await browser.send(cover, { headers: { range: 'bytes=7-13' } })
    expect(part.status).toBe(206)
    expect(await part.text()).toBe('ramverk')

    await vi.waitFor(async () => {
      const files = await readdir(installation.temporary)
      expect(files.filter((name) => name.startsWith('ramverk-'))).toEqual([])
    })
  })

  it('renders views in a layout', async () => {
    const response = await new Browser().send('/about')

    expect(response.headers.get('content-type')).toBe('text/html; charset=utf-8')
    expect(await response.text()).toBe(
      '<!DOCTYPE html>\n<title>About Blogs &amp; more</title>\n<nav>/about</nav>\n' +
        '<h1>Blogs &amp; more</h1>\n\n',
    )
  })

  it('serves assets that browsers can cache', async () => {
    const response = await new Browser().send('/assets/app.css')

    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('text/css; charset=utf-8')
    expect(response.headers.get('cache-control')).toBe('public, max-age=60')
    expect(await response.text()).toContain('color: black')
  })

  describe('errors', () => {
    it.each(['/missing', '/assets/missing.css', '/assets/%2e%2e/server.ts'])(
      "shows the app's own page for %s",
      async (path) => {
        const response = await new Browser().send(path)

        expect(response.status).toBe(404)
        expect(await response.text()).toBe('Page not found: Not Found')
      },
    )

    it('does not reveal to visitors which pages exist', async () => {
      const path = '/posts/1/missing'

      expect((await new Browser().send(path)).status).toBe(302)
      expect((await (await login('Ada')).send(path)).status).toBe(404)
    })

    it('lists the allowed methods', async () => {
      const response = await new Browser().send('/crash', { method: 'DELETE' })

      expect(response.status).toBe(405)
      expect(response.headers.get('allow')).toBe('GET, HEAD')
    })

    it('hides the details of a crash from the client, but logs them', async () => {
      const response = await new Browser().send('/crash')

      expect(response.status).toBe(500)
      expect(await response.text()).toBe('Internal Server Error')
      expect(response.headers.get('cache-control')).toBe('private, no-cache')
      await vi.waitFor(() => expect(app.output()).toContain('database password is hunter2'))
      expect((await new Browser().send('/login')).status).toBe(200)
    })
  })

  describe('process', () => {
    it('finishes ongoing requests before it stops', async () => {
      const other = await start(installation)
      const response = fetch(`${other.origin}/slow`)
      await vi.waitFor(() => expect(other.output()).toContain('slow request started'))

      const stopped = other.stop()

      expect(await (await response).text()).toBe('done')
      const finished = performance.now()
      expect(await stopped).toBe(0)
      // Connections that are kept open would otherwise delay it by several seconds.
      expect(performance.now() - finished).toBeLessThan(2000)
      await expect(fetch(other.origin)).rejects.toThrow()
    })

    it('does not start with a secret that is too short', async () => {
      await expect(start(installation, { COOKIE_SECRET: 'short' })).rejects.toThrow(
        /Exited with 1: .*"http.cookies.secret" must be at least 32 characters/s,
      )
    })
  })

  it.each(['ramverk/dist/store.js', 'ramverk/http/cookies'])(
    'does not let apps import %s',
    async (name) => {
      const run = promisify(execFile)(
        process.execPath,
        ['--input-type=module', '--eval', `import '${name}'`],
        { cwd: installation.directory },
      )

      await expect(run).rejects.toThrow('ERR_PACKAGE_PATH_NOT_EXPORTED')
    },
  )
})
