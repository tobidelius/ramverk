import { randomUUID } from 'node:crypto'
import { copyFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { setTimeout as sleep } from 'node:timers/promises'
import {
  Application,
  config,
  HttpError,
  type Middleware,
  Routes,
  state,
  UploadedFile,
} from 'ramverk'
import { serveStatic } from 'ramverk/middleware/serve-static'

/**
 * Small app that is used the way a real one would be: users log in, write posts and upload
 * covers. The tests run it as a process of its own, with the built package.
 */

interface Post {
  id: number
  author: string
  title: string
  version: number
  cover?: string
}

const uploads = process.env.UPLOADS ?? 'uploads'
const posts = config<Map<number, Post>>('posts')
const user = state<string>('user')

const requireLogin: Middleware = async (ctx, next) => {
  const name = ctx.cookies.signed.get('user')
  if (name === undefined) {
    ctx.redirect(`/login?return_to=${encodeURIComponent(ctx.request.path)}`)
    return
  }
  ctx.set(user, name)
  await next()
}

const postRoutes = new Routes()
  .use(requireLogin)
  .get('/', (ctx) => {
    const titles = Array.from(ctx.app.get(posts).values(), (post) => post.title)
    ctx.response.set('content-type', 'application/json')
    ctx.response.body = JSON.stringify(titles)
  })
  .post('/', (ctx) => {
    const { title } = ctx.request.body
    if (typeof title !== 'string' || title === '') throw new HttpError(422, 'Title is required')

    const all = ctx.app.get(posts)
    const post = { id: all.size + 1, author: ctx.get(user), title, version: 1 }
    all.set(post.id, post)
    ctx.redirect(`/posts/${post.id}`, 303)
  })
  .map('/:id', (routes) => {
    const post = state<Post>('post')

    routes.use(async (ctx, next) => {
      const found = ctx.app.get(posts).get(Number(ctx.params.id))
      if (!found) throw new HttpError(404, 'No such post')
      ctx.set(post, found)
      await next()
    })

    routes.get('/', (ctx) => {
      const { id, version, title, author } = ctx.get(post)
      ctx.response.set('etag', `"${id}-${version}"`)
      if (ctx.fresh) return
      ctx.response.body = `${title} by ${author}`
    })

    routes.put('/', (ctx) => {
      const { title } = ctx.request.body
      if (typeof title !== 'string') throw new HttpError(422, 'Title is required')
      const found = ctx.get(post)
      found.title = title
      found.version++
      ctx.response.status = 204
    })

    routes.post('/cover', async (ctx) => {
      const { cover } = ctx.request.body
      if (!(cover instanceof UploadedFile)) throw new HttpError(422, 'Choose a file')
      const name = `${randomUUID()}.png`
      await copyFile(cover.path, `${uploads}/${name}`)
      ctx.redirect(`/covers/${name}`, 303)
    })
  })

const app = new Application()

if (process.env.COOKIE_SECRET) app.set('http.cookies.secret', process.env.COOKIE_SECRET)

app.on('boot', async (app) => {
  await sleep(1)
  app.set(posts, new Map())
})

app.use(async (ctx, next) => {
  try {
    await next()
  } catch (error) {
    if (!(error instanceof HttpError) || error.status !== 404) throw error
    ctx.response.status = 404
    ctx.response.body = `Page not found: ${error.message}`
  }
})

app.use(
  serveStatic(new URL('public', import.meta.url), {
    prefix: '/assets',
    cacheControl: 'public, max-age=60',
  }),
  serveStatic(uploads, { prefix: '/covers' }),
)

app.map('/', (routes) => {
  routes.get('/login', (ctx) => {
    ctx.response.body = 'Log in'
  })

  routes.post('/login', (ctx) => {
    const { name } = ctx.request.body
    if (typeof name !== 'string' || name === '') throw new HttpError(422, 'Name is required')
    ctx.cookies.signed.set('user', name, { maxAge: 3600 })
    const { return_to: returnTo } = ctx.request.query
    ctx.redirect(typeof returnTo === 'string' ? returnTo : '/posts', 303)
  })

  routes.get('/about', (ctx) => {
    ctx.render('about', { name: 'Blogs & more' })
  })

  routes.post('/logout', (ctx) => {
    ctx.cookies.delete('user')
    ctx.redirect('/login', 303)
  })

  routes.get('/crash', () => {
    throw new Error('database password is hunter2')
  })

  routes.get('/slow', async (ctx) => {
    console.log('slow request started')
    await sleep(300)
    ctx.response.body = 'done'
  })
})

app.map('/posts', postRoutes)

const server = createServer(await app.listener()).listen(0, '127.0.0.1', () => {
  console.log(`listening on http://127.0.0.1:${(server.address() as AddressInfo).port}`)
})

process.on('SIGTERM', () => {
  server.close()
  setInterval(() => server.closeIdleConnections(), 50).unref()
})
