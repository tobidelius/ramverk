# Getting started

Ramverk requires Node.js 26 or later, which runs TypeScript files directly. There is no build step in this guide.

## Create a project

```sh
mkdir my-app
cd my-app
npm init -y
npm pkg set type=module
npm install ramverk
```

## Create an app

Save this as `app.ts`:

```ts
import { createServer } from 'node:http'
import { Application } from 'ramverk'

const app = new Application()

app.use((ctx) => {
  ctx.response.body = `Hello from ${ctx.request.pathname}`
})

createServer(await app.listener()).listen(3000)
```

`app.listener()` boots the app and returns a function that handles requests. The server is a regular Node server that you create and run yourself.

Start it, and open <http://localhost:3000/world>:

```sh
node app.ts
```

The page shows `Hello from /world`. To restart when a file changes, use `node --watch app.ts`.

## Add middleware

Middleware are functions that run for every request, in the order you add them. Each one gets the context, `ctx`, and a `next` function that runs the rest.

Add this above the existing `app.use()`:

```ts
app.use(async (ctx, next) => {
  const start = performance.now()
  await next()
  ctx.response.set('x-response-time', `${performance.now() - start}ms`)
})
```

Code before `await next()` runs on the way in, and code after it on the way out. The response isn't sent until all middleware has finished, so headers can still be set after `next()`.

Middleware that doesn't call `next()` stops there, and the rest never runs. If every middleware calls `next()` and nothing handles the request, the response is a 404.

## Add routes

Use `app.map()` to answer different paths. Replace the `app.use()` that says hello with this:

```ts
app.map('/', (routes) => {
  routes.get('/', (ctx) => {
    ctx.response.body = 'Home'
  })

  routes.get('/hello/:name', (ctx) => {
    ctx.response.body = `Hello ${ctx.params.name}`
  })
})
```

Other paths now get a 404 response. See [Routing](guide/routing.md) for more.

To send HTML pages, use templates with `ctx.render()`. See [Views](guide/views.md).

## Read a form or JSON body

Ramverk parses forms, file uploads and JSON before your middleware runs. The result is in `ctx.request.body`:

```ts
app.use((ctx) => {
  ctx.response.set('content-type', 'application/json')
  ctx.response.body = JSON.stringify({ received: ctx.request.body })
})
```

Objects are not converted to JSON for you, so use `JSON.stringify()` and set `content-type`.

See [Request bodies](guide/bodies.md) and [File uploads](guide/uploads.md) for more.

## Respond with an error

Throw an `HttpError` to stop and send an error response:

```ts
import { Application, HttpError } from 'ramverk'

const app = new Application()

app.use((ctx) => {
  if (ctx.request.pathname !== '/') throw new HttpError(404)
  ctx.response.body = 'Home'
})
```

Any other error becomes a 500 response. In development, the response includes the stack trace. Set `NODE_ENV=production` in production to hide it.

## Next steps

- [Routing](guide/routing.md)
- [Views](guide/views.md)
- [Request bodies](guide/bodies.md)
- [File uploads](guide/uploads.md)
- [Configuration](guide/configuration.md)
- [Cookies](guide/cookies.md)
- [Static files](guide/static-files.md)
- [Caching](guide/caching.md)
- [Deployment](guide/deployment.md)
