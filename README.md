# Ramverk

[![CI](https://github.com/tobidelius/ramverk/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/tobidelius/ramverk/actions/workflows/ci.yml)

A backend web application framework for TypeScript, built on Node's own HTTP modules and without runtime dependencies.

Ramverk handles requests with async middleware and typed configuration. It gives you a request listener, and the server is yours to create and run.

```ts
import { createServer } from 'node:http'
import { Application } from 'ramverk'

const app = new Application()

app.use(async (ctx, next) => {
  const start = performance.now()
  await next()
  ctx.response.set('x-response-time', `${performance.now() - start}ms`)
})

app.use((ctx) => {
  ctx.response.body = `Hello from ${ctx.request.pathname}`
})

createServer(await app.listener()).listen(3000)
```

See the [documentation](docs/README.md) to get started.

Ramverk speaks HTTP/1.1. To serve clients over HTTP/2, put a proxy such as nginx or a CDN in front of it.

Requires Node.js 26 or later. Ramverk is in early development, so expect the API to change.
