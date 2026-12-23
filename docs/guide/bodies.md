# Request bodies

Ramverk parses forms and JSON for you. The result is in `ctx.request.body`:

```ts
app.map('/users', (users) => {
  users.post('/', (ctx) => {
    const { name } = ctx.request.body
    if (typeof name !== 'string' || name === '') throw new HttpError(422, 'Name is required')

    ctx.response.status = 201
    ctx.response.body = `Created ${name}`
  })
})
```

The body is always an object. It is empty if the request has no body.

| `content-type` | Values |
| --- | --- |
| `application/x-www-form-urlencoded` | Strings |
| `multipart/form-data` | Strings and [uploaded files](uploads.md) |
| `application/json`, and types ending in `+json` | Any JSON value |

## Check the values

Clients can send anything, so a value may be missing or have another type than you expect. The types reflect that: TypeScript makes you check a value, as with `typeof` above, before you use it as a string.

## Nested names

Names in forms can describe objects and lists, the same way as in Ruby on Rails:

| Form | `ctx.request.body` |
| --- | --- |
| `user[name]=Ada` | `{ user: { name: 'Ada' } }` |
| `tags[]=a&tags[]=b` | `{ tags: ['a', 'b'] }` |
| `items[][id]=1&items[][id]=2` | `{ items: [{ id: '1' }, { id: '2' }] }` |

Without `[]`, a name that is repeated only keeps its last value. The query string, `ctx.request.query`, works the same way.

## JSON that isn't an object

Other JSON values, such as a list, are stored under `_json`:

```ts
app.use((ctx) => {
  // For the body [1, 2, 3]
  ctx.request.body._json // [1, 2, 3]
})
```

## Other types

Bodies of other types are not read, so `ctx.request.body` is empty. Read them from `ctx.request.raw`, which is Node's own request:

```ts
app.use(async (ctx) => {
  let text = ''
  ctx.request.raw.setEncoding('utf8')
  for await (const chunk of ctx.request.raw) {
    text += chunk
    if (text.length > 100_000) throw new HttpError(413)
  }
  ctx.response.body = text
})
```

The limits below don't apply here, so set your own as in the example.

## Errors and limits

The body is parsed before any middleware runs. If that fails, no middleware runs, and the client gets an error:

| Status | Reason |
| --- | --- |
| 400 | The body is malformed, isn't valid UTF-8, or has too many or too deeply nested parameters |
| 413 | The body is too large |
| 415 | The body is compressed |

JSON and forms can be up to 1 MiB by default. Change it with `http.body.maxSize`:

```ts
app.set('http.body.maxSize', 5 * 1024 * 1024)
```

See [Configuration](configuration.md#limits) for all limits.
