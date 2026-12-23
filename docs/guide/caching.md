# Caching

Browsers can keep a response and use it again. Ramverk does the safe part of this for you, and you can go further where it matters.

## Automatic etags

An `etag` identifies the content of a response. The browser sends it back the next time in `if-none-match`, and if the content is the same, the app answers with an empty 304 response. The browser then uses its own copy.

Ramverk adds an `etag` to GET and HEAD responses with status 200, if the body is text or bytes. Streams don't get one, since the whole body is needed to create it.

This saves bandwidth, but your code still runs to create the body. To turn it off:

```ts
app.set('http.etag', false)
```

## Skip the work

If you can tell that nothing has changed without creating the body, set `etag` yourself and check `ctx.fresh`:

```ts
app.map('/posts', (posts) => {
  posts.get('/:id', async (ctx) => {
    const post = await findPost(ctx.params.id)

    ctx.response.set('etag', `"${post.id}-${post.version}"`)
    if (ctx.fresh) return

    ctx.response.body = await renderPost(post)
  })
})
```

When `ctx.fresh` is true, the browser already has the current version. Return without a body, and the app sends the 304 response.

The value must be in double quotes, and must change whenever the response does. If the page also shows the name of the user, for example, include the user in the `etag`.

You can use a date in `last-modified` instead, or both. Dates are only exact to the second, so prefer `etag` for things that change often:

```ts
ctx.response.set('last-modified', post.updatedAt.toUTCString())
if (ctx.fresh) return
```

## Who can keep a response

The `cache-control` header decides who can keep a response, and for how long. Unless you set it, or `expires`, Ramverk sends `private, no-cache`:

- `private`: only the user's browser can keep it, not a cache that is shared between users, such as a CDN.
- `no-cache`: the browser must check with the app before using its copy again.

Set the header to change that:

```ts
// The same for everyone. Browsers and CDNs can use it for an hour without asking.
ctx.response.set('cache-control', 'public, max-age=3600')

// Never keep it, such as for a page with sensitive details.
ctx.response.set('cache-control', 'no-store')
```

> **Warning:** Only use `public` for responses that are the same for everyone, and that don't set cookies. Otherwise a CDN can send one user's page or cookies to another.

You can't take back a response that a browser may use without asking, so start with a short `max-age`.

Error responses always get the default, since caching headers set before the error are removed.
