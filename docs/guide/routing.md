# Routing

Add routes with `app.map()`. It takes a path prefix, and a function that adds routes below it:

```ts
import { Application } from 'ramverk'

const app = new Application()

app.map('/users', (users) => {
  users.get('/', (ctx) => {
    ctx.response.body = 'All users'
  })

  users.get('/:id', (ctx) => {
    ctx.response.body = `User ${ctx.params.id}`
  })
})
```

There are methods for `get`, `post`, `put`, `patch`, `delete`, `head` and `options`. Use `add()` for others, such as `users.add('PROPFIND', '/', handler)`.

Routes run after all middleware added with `app.use()`, even if you add the middleware later. If a middleware doesn't call `next()`, no route runs.

## Patterns

| Segment | Matches | Example |
| --- | --- | --- |
| `users` | That exact text, case-sensitive | `/users` |
| `:id` | Any single segment | `/users/:id` matches `/users/42` |
| `*path` | The rest of the path, at least one segment | `/files/*path` matches `/files/a/b.txt` |

When several routes match, exact text wins over parameters, and parameters over wildcards. Within a group, the order you add them in doesn't matter. If you map several groups to the same prefix, the first one with a matching route is used.

Extra slashes are ignored, so `/users/` is the same as `/users`.

Matched values are in `ctx.params`, percent-decoded and typed from the pattern.

> **Warning:** Params come from the client and can contain anything, including `/` and `..`. Don't use them as file paths without checking that the result stays in the right directory.

## Middleware for some routes

Pass middleware before the handler to run it for one route, or call `use()` to run it for all routes in a group:

```ts
app.map('/admin', (admin) => {
  admin.use(requireLogin)
  admin.get('/', showDashboard)
  admin.delete('/users/:id', requireOwner, deleteUser)
})
```

Middleware in a group only runs when one of its routes matches, so `/admin/missing` gives a 404 without running `requireLogin`.

## Nest groups

Groups have a `map()` method too, which works the same way as `app.map()`:

```ts
app.map('/orgs/:org', (org) => {
  org.use(loadOrg)
  org.get('/', showOrg) // /orgs/:org

  org.map('/repos', (repos) => {
    repos.use(requireMember)
    repos.get('/:repo', (ctx) => {
      // /orgs/:org/repos/:repo
      ctx.response.body = `${ctx.params.org}/${ctx.params.repo}`
    })
  })
})
```

Prefixes are joined, and routes get the parameters of every prefix above them. Middleware runs from the outside in, so a request for `/orgs/a/repos/b` runs `loadOrg`, then `requireMember`, then the route.

## Split routes into files

Create a `Routes` object and map it where you want it, in the app or in another group:

```ts
import { Application, Routes } from 'ramverk'

const posts = new Routes().get('/', (ctx) => {
  ctx.response.body = 'All posts'
})

const app = new Application()
app.map('/posts', posts)
```

If the prefix has parameters, name them to get the right types:

```ts
import { Application, Routes, type RouteParams } from 'ramverk'

const repos = new Routes<RouteParams<'/orgs/:org'>>().get('/:repo', (ctx) => {
  ctx.response.body = `${ctx.params.org}/${ctx.params.repo}`
})

const app = new Application()
app.map('/orgs/:org', repos)
```

If a prefix and a route below it use the same parameter name, you get the route's value. Give them different names if you need both.

## Redirect

Send the client to another URL with `ctx.redirect()`:

```ts
app.map('/posts', (posts) => {
  posts.post('/', async (ctx) => {
    const post = await createPost(ctx.request.body)
    ctx.redirect(`/posts/${post.id}`, 303)
  })

  posts.get('/latest', (ctx) => {
    ctx.redirect('/posts/42')
  })
})
```

It doesn't stop your code, so `return` afterwards if there is more to skip.

| Status | Use it when |
| --- | --- |
| `302` (default) | The redirect is temporary |
| `303` | A form was handled, and the browser should continue with a GET request |
| `301` | The page has moved for good |
| `307`, `308` | As `302` and `301`, but the client must repeat the same method and body |

To protect your users, `ctx.redirect()` throws if the URL leads to another host than the one in the request. A link with `?return_to=https://evil.example` can then not send someone to a fake copy of your site. Any port on the same host is fine, but a subdomain counts as another host.

Set `external` when you do want to leave the site:

```ts
app.use((ctx) => {
  ctx.redirect('https://example.com/', { external: true })
})
```

Set the status in the same place if you need another one, as in `{ external: true, status: 301 }`.

> **Warning:** Don't set `external` for a URL that comes from the client.

Behind a proxy that changes the `host` header, the app needs [`http.trustProxy`](deployment.md#trust-the-proxy) to recognize full URLs to your own site. Paths such as `/login` always work.

## Paths and methods without a route

A request that passes all middleware without matching a route gives a 404 error. If the path exists but not for the method, it gives a 405 error with an `allow` header.

Both are thrown as `HttpError`, so you can show your own page from middleware:

```ts
app.use(async (ctx, next) => {
  try {
    await next()
  } catch (error) {
    if (!(error instanceof HttpError) || error.status !== 404) throw error
    ctx.response.status = 404
    ctx.response.body = 'There is nothing here'
  }
})
```

`HEAD` requests use the `GET` route, without sending the body, unless the path has its own `HEAD` route. `OPTIONS` requests are not answered for you.
