# Cookies

Read and change cookies with `ctx.cookies`:

```ts
app.use((ctx) => {
  ctx.cookies.set('theme', 'dark', { maxAge: 60 * 60 * 24 * 365 })
  ctx.cookies.get('theme') // 'dark'
  ctx.cookies.has('theme') // true
  ctx.cookies.delete('theme')
})
```

Changes are visible right away, so `get()` returns what you last set, and not only what the client sent. It returns `undefined` if there is no such cookie.

Values are text. Any characters work, since values are percent-encoded. Use `JSON.stringify()` to store an object.

## Choose a kind

| | Client can read it | Client can change it | Use it for |
| --- | --- | --- | --- |
| `ctx.cookies` | Yes | Yes | Preferences, such as a theme |
| `ctx.cookies.signed` | Yes | No | Values you need to trust, such as a user id |
| `ctx.cookies.encrypted` | No | No | Values that are also private, such as an email address |

All three have the same methods.

## Options

| Option | Default | Description |
| --- | --- | --- |
| `maxAge` | None | Seconds until the cookie expires. |
| `expires` | None | Date when the cookie expires. `maxAge` takes precedence. |
| `path` | `/` | Path the cookie is sent to, including everything below it. |
| `domain` | The current host only | Domain the cookie is sent to, including its subdomains. |
| `secure` | `true` over HTTPS or with `sameSite: 'none'` | Only send the cookie over HTTPS. |
| `httpOnly` | `true` | Hide the cookie from JavaScript in the browser. |
| `sameSite` | `lax` | When to send the cookie with requests from other sites: `strict`, `lax` or `none`. |

Without `maxAge` and `expires`, the cookie lasts until the browser is closed.

If a proxy handles HTTPS for you, turn on `http.trustProxy`. Otherwise the app doesn't know that the request was secure, and leaves out `secure`. See [Deployment](deployment.md#trust-the-proxy).

## Signed and encrypted cookies

### Set a secret

Create a secret:

```sh
openssl rand -hex 32
```

Keep it out of your source code, for example in an environment variable:

```ts
const secret = process.env.COOKIE_SECRET
if (!secret) throw new Error('Set COOKIE_SECRET')

app.set('http.cookies.secret', secret)
```

The secret must be at least 32 characters, or the app refuses to boot. Anyone who has it can read and fake your cookies.

### Use them

```ts
app.use((ctx) => {
  ctx.cookies.signed.set('user', '42', { maxAge: 60 * 60 * 24 })
  ctx.cookies.signed.get('user') // '42'

  ctx.cookies.encrypted.set('email', 'ada@example.com')
  ctx.cookies.encrypted.get('email') // 'ada@example.com'
})
```

If a cookie was changed, has expired or was made with an unknown secret, `get()` returns `undefined` and `has()` returns `false`, as if it didn't exist.

Read a cookie the same way as it was set. `ctx.cookies.get('user')` returns the signed text as the client sent it, without checking it.

### Set an expiry

For signed and encrypted cookies, `maxAge` and `expires` are also checked by the app. A copied cookie stops working when it expires, even if the client keeps it.

Without either, a copy works for as long as the secret does. Always set `maxAge` on cookies that log someone in.

### Change the secret

Use a list with the new secret first, so existing cookies keep working:

```ts
app.set('http.cookies.secret', [newSecret, oldSecret])
```

New cookies use the first secret. The others are only used to read existing cookies. Remove the old secret once those have expired, or right away if it has leaked.

## Good to know

- **Deleting:** browsers only delete a cookie if `path` and `domain` are the same as when it was set, so pass the same values to `delete()`.
- **Size:** `set()` throws if the name and encoded value are larger than 4096 bytes together, since browsers ignore such cookies. Signing and encrypting make the value about a third larger.
- **Errors:** when middleware throws, the error response is sent without the cookies that were set before it.
