# Static files

`serveStatic()` is middleware that serves the files in a directory. It is included with Ramverk, but has its own import:

```ts
import { Application } from 'ramverk'
import { serveStatic } from 'ramverk/middleware/serve-static'

const app = new Application()

app.use(serveStatic('public'))
```

A request for `/css/app.css` now gets the file `public/css/app.css`.

The directory must exist when the app starts. A relative path is relative to where you start the process. To make it relative to the current file instead, use a URL:

```ts
app.use(serveStatic(new URL('../public', import.meta.url)))
```

## Files that don't exist

If there is no such file, the request goes on to the next middleware, and then to your [routes](routing.md). An app without any routes answers with an empty 200 response, so add routes to get a 404 for missing files. This is enough:

```ts
import { Application, Routes } from 'ramverk'
import { serveStatic } from 'ramverk/middleware/serve-static'

const app = new Application()

app.use(serveStatic('public'))
app.map('/', new Routes())
```

## Who can see the files

Middleware runs in the order you add it. Files are public if you add `serveStatic()` before the middleware that checks if the user is logged in, and protected if you add it after.

Add it with `app.use()`. In a group of routes, middleware only runs when a route matches.

These are never served:

- Files outside the directory. Symbolic links are followed though, so don't link to anything private.
- Files and directories with a name that starts with a dot, such as `.env`, unless you set `dotfiles`.

## Options

| Option | Default | Description |
| --- | --- | --- |
| `prefix` | `/` | Path the files are served below. |
| `cacheControl` | The app's default | The `cache-control` header, or a function that returns it. |
| `index` | `index.html` | File to serve for a directory, or `false` for none. |
| `dotfiles` | `false` | Serve files and directories with a name that starts with a dot. |
| `types` | None | More media types, by file extension. |

The prefix isn't part of the path in the directory. Here, `/assets/app.css` is the file `dist/app.css`:

```ts
app.use(serveStatic('dist', { prefix: '/assets' }))
```

Files with an unknown extension are sent as `application/octet-stream`, which browsers download. Add the types you need:

```ts
app.use(serveStatic('public', { types: { gpx: 'application/gpx+xml' } }))
```

## Caching

By default, browsers check with the app before using their copy of a file again, and get an empty 304 response if it hasn't changed.

If your build tool puts a hash in the file names, such as `app-3f9a1c.js`, a file never changes. Let browsers use it without checking:

```ts
app.use(
  serveStatic('dist/assets', {
    prefix: '/assets',
    cacheControl: 'public, max-age=31536000, immutable',
  }),
)
```

Use a function to decide for each file. It gets the path in the directory:

```ts
app.use(
  serveStatic('public', {
    cacheControl: (path) => (path.startsWith('fonts/') ? 'public, max-age=604800' : undefined),
  }),
)
```

See [Caching](caching.md) for what the values mean.

## Large files

Files are streamed, so their size doesn't affect memory use. Browsers can ask for a part of a file, which they need to jump in video and audio, and to resume downloads.

Files are not compressed. Let your [proxy](deployment.md) do that, or serve the files directly from it if you have a lot of traffic.
