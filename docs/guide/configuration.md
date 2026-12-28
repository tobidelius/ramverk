# Configuration

Configuration is read and written on the app:

```ts
import { Application } from 'ramverk'

const app = new Application()

app.set('http.trustProxy', true)
app.get('http.trustProxy') // true
```

Set everything before the app boots, which happens when you call `app.listener()` or `app.boot()`. After that, the configuration is locked and `set()` throws.

Reading a key that has no value and no default also throws. Use `app.has()` to check first.

## Environment variables

Ramverk only reads `NODE_ENV`, which is available as `app.env` and defaults to `development`. Read other variables yourself:

```ts
app.set('http.trustProxy', process.env.TRUST_PROXY === 'true')
```

## Your own keys

Create a typed key with `config()`:

```ts
import { Application, config } from 'ramverk'

export const databaseUrl = config<string>('db.url')
export const poolSize = config('db.poolSize', 10)

const app = new Application()
app.set(databaseUrl, 'postgres://localhost/app')

app.get(databaseUrl) // string
app.get(poolSize) // 10, the default
```

In middleware, the app is available as `ctx.app`, so use `ctx.app.get(poolSize)`.

To use plain strings instead, add the keys to the `Configuration` interface:

```ts
declare module 'ramverk' {
  interface Configuration {
    'mail.from': string
  }
}

app.set('mail.from', 'hello@example.com')
```

## Set values during boot

Use a `boot` hook for values that take time to create. Hooks run one at a time, before the configuration is locked:

```ts
app.on('boot', async (app) => {
  app.set(databaseUrl, await fetchDatabaseUrl())
})
```

If a hook fails, `app.listener()` rejects and the app doesn't start.

## All settings

### General

| Key | Default | Description |
| --- | --- | --- |
| `exposeErrors` | `true` in development and test, otherwise `false` | Show error messages and stack traces in responses. |

### Requests

| Key | Default | Description |
| --- | --- | --- |
| `http.trustProxy` | `false` | Trust `x-forwarded-proto` and `x-forwarded-host`. See [Deployment](deployment.md#trust-the-proxy). |
| `http.tldLength` | `1` | Number of parts in the top-level domain, used for `ctx.request.domain` and `subdomain`. Use `2` for domains such as `example.co.uk`. |
| `http.etag` | `true` | Add an `etag` to responses. See [Caching](caching.md#automatic-etags). |
| `http.cookies.secret` | None | Secret for signed and encrypted cookies. See [Cookies](cookies.md#set-a-secret). |

### Views

| Key | Default | Description |
| --- | --- | --- |
| `views.paths` | `['views']` | Directories with templates. See [Views](views.md#directories). |
| `views.layout` | `false` | Layout for templates that don't choose one. See [Views](views.md#layouts). |
| `views.cache` | `false` in development, otherwise `true` | Read templates only once. |

### Limits

Limits protect the app from requests that would use too much memory or disk. Sizes are in bytes. Each limit must be a non-negative integer or `Infinity`, or the app refuses to boot.

| Key | Default | Applies to | Status when exceeded |
| --- | --- | --- | --- |
| `http.body.maxSize` | 1 MiB | A JSON or urlencoded body, or all fields of a multipart body together | 413 |
| `http.body.maxFileSize` | 100 MiB | Each uploaded file | 413 |
| `http.body.maxFiles` | 20 | Number of uploaded files | 413 |
| `http.body.maxMultipartSize` | 110 MiB | A whole multipart body | 413 |
| `http.urlencoded.maxSize` | 4 MiB | The query string | 400 |
| `http.urlencoded.maxParams` | 4096 | Number of parameters in a query string or form | 400 |
| `http.urlencoded.maxDepth` | 32 | Levels in a parameter name, where `a[b][c]` has three | 400 |

To accept larger files, raise both `http.body.maxFileSize` and `http.body.maxMultipartSize`:

```ts
app.set('http.body.maxFileSize', 500 * 1024 * 1024)
app.set('http.body.maxMultipartSize', 510 * 1024 * 1024)
```
