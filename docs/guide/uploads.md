# File uploads

Files come from forms that use `multipart/form-data`:

```html
<form action="/avatar" method="post" enctype="multipart/form-data">
  <input type="file" name="avatar">
  <button>Upload</button>
</form>
```

Each file is saved to a temporary file, and is an `UploadedFile` in `ctx.request.body`:

```ts
import { randomUUID } from 'node:crypto'
import { copyFile } from 'node:fs/promises'
import { Application, HttpError, UploadedFile } from 'ramverk'

const app = new Application()

app.map('/avatar', (routes) => {
  routes.post('/', async (ctx) => {
    const { avatar } = ctx.request.body
    if (!(avatar instanceof UploadedFile)) throw new HttpError(422, 'Choose a file')

    await copyFile(avatar.path, `uploads/${randomUUID()}`)
    ctx.response.status = 201
  })
})
```

Other fields in the form are strings, as in any [request body](bodies.md).

## Keep the file

The temporary file is deleted when the response closes. Copy it somewhere else before your middleware finishes, as in the example. Work that continues after the response, such as a background job, can't use the temporary file.

## What you get

| Property | Description |
| --- | --- |
| `path` | Path of the temporary file |
| `size` | Size in bytes |
| `filename` | Name on the client's computer, without directories |
| `type` | Media type, such as `image/png` |

> **Warning:** `filename` and `type` come from the client, and can be anything. Save files under a name you create yourself, and check the content if the type matters. A file that claims to be an image can be an HTML page with scripts.

## Several files

Use a name that ends with `[]` to get a list:

```html
<input type="file" name="photos[]" multiple>
```

```ts
app.use(async (ctx) => {
  const { photos } = ctx.request.body
  const files = Array.isArray(photos) ? photos.filter((file) => file instanceof UploadedFile) : []

  ctx.response.body = `Got ${files.length} files`
})
```

If no file is selected, the field is left out of the body.

## Limits

| Key | Default |
| --- | --- |
| `http.body.maxFileSize` | 100 MiB for each file |
| `http.body.maxFiles` | 20 files |
| `http.body.maxMultipartSize` | 110 MiB for the whole body |

Larger uploads get a 413 error. To accept larger files, raise both size limits. If you use a proxy, it may have [limits of its own](deployment.md#limit-uploads), which can also differ between paths.

Uploads are saved before any middleware runs, so also before you check if the user is logged in. Anyone who can reach the app can therefore use disk space for as long as their request lasts. Lower the limits if you don't need large files:

```ts
app.set('http.body.maxFileSize', 10 * 1024 * 1024)
app.set('http.body.maxMultipartSize', 11 * 1024 * 1024)
```

If the app doesn't use uploads at all, set `http.body.maxFiles` to `0`.
