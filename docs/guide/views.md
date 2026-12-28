# Views

Views are HTML pages with JavaScript in them. Ramverk comes with a fast engine for EJS templates. Create one in the directory `views`:

```html
<!-- views/posts/show.ejs -->
<h1><%= post.title %></h1>

<% for (const comment of post.comments) { -%>
  <p><%= comment.text %></p>
<% } -%>
```

Then send it with `ctx.render()`:

```ts
app.map('/posts', (posts) => {
  posts.get('/:id', async (ctx) => {
    const post = await findPost(ctx.params.id)
    ctx.render('posts/show', { post })
  })
})
```

Templates can't use `await`, so fetch everything they need first.

## Tags

| Tag | Description |
| --- | --- |
| `<%= value %>` | Write a value, escaped for HTML |
| `<%- value %>` | Write a value as it is |
| `<% code %>` | Run code, such as a loop or condition |
| `<%# comment %>` | Leave out of the result |
| `<%%` and `%%>` | Write `<%` and `%>` |

End a tag with `-%>` to remove the line break after it. `<%_` removes the spaces before the tag, and `_%>` the spaces and line break after it.

> **Warning:** Never use `<%-` for text from users, since it can contain scripts. Always put quotes around attributes, as in `<a title="<%= title %>">`. Escaping doesn't make a value safe inside `<script>`, or a link safe to follow: a URL from a user can start with `javascript:`.

## Data

The data you pass is available as variables. `ctx` is always there too, when you use `ctx.render()`:

```html
<a href="/" <% if (ctx.request.pathname === '/') { %>class="active"<% } %>>Home</a>
```

A variable that doesn't exist gives an error, so misspelled names don't go unnoticed. For data that is optional, use `locals`:

```html
<% if (locals.notice) { %><p><%= locals.notice %></p><% } %>
```

## Layouts

A layout is the page around your views, with everything they have in common. It writes the view with `<%- body %>`:

```html
<!-- views/application.ejs -->
<!DOCTYPE html>
<html>
  <head><title><%= locals.title ?? 'My app' %></title></head>
  <body><%- body %></body>
</html>
```

Use it for all views:

```ts
app.set('views.layout', 'application')
```

A view can pass data to its layout, or use another one:

```html
<% layout('application', { title: post.title }) -%>
<h1><%= post.title %></h1>
```

You can also choose when rendering, which goes before what the view says. Use `false` for no layout:

```ts
app.use((ctx) => {
  ctx.render('posts/list', { posts }, { layout: false })
})
```

A layout can call `layout()` too, to be placed in another one.

## Reuse parts

Use `include()` to write another template. It gets the same data, and any you add:

```html
<% for (const post of posts) { -%>
  <%- include('./item', { post }) %>
<% } -%>
```

Names that start with `./` or `../` are relative to the template, and others to the views directory. An included template doesn't get the default layout.

## Other text

`app.render()` returns the text instead of sending it, such as for an email:

```ts
const html = app.render('mail/welcome', { user }, { layout: false })
```

`ctx.render()` sends HTML, unless the name of the template has another file extension. `feed.xml` is the file `feed.xml.ejs`, and is sent as XML:

```ts
app.use((ctx) => {
  ctx.render('posts/feed.xml', { posts }, { layout: false })
})
```

## Directories

Templates are read from `views`, relative to where you start the process. Set `views.paths` to change it. With several directories, a template is taken from the first one that has it, so you can replace templates from a package with your own:

```ts
app.set('views.paths', [
  new URL('../views', import.meta.url),
  new URL('../node_modules/some-package/views', import.meta.url),
])
```

In development, changes to templates show right away. Otherwise they are read once, so restart the app after changing them.

> **Warning:** Templates are code. Never create one from what a user has written.
