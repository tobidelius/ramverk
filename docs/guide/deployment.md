# Deployment

In production, run the app behind a proxy, such as nginx, a load balancer or a CDN. The proxy handles HTTPS and HTTP/2, and forwards requests to the app over HTTP/1.1.

## Checklist

- Set `NODE_ENV=production`, so stack traces aren't shown to clients.
- Turn on `http.trustProxy` if the proxy sets the headers described below.
- Set `http.cookies.secret` from the environment if you use [signed or encrypted cookies](cookies.md#signed-and-encrypted-cookies).
- Report errors to somewhere you will see them.
- Close the server when the process is asked to stop.

## Trust the proxy

The app only sees the connection from the proxy, which usually isn't encrypted. To know which protocol and host the client used, it needs two headers from the proxy:

- `x-forwarded-proto`: `http` or `https`
- `x-forwarded-host`: the host, such as `www.example.com`

Turn on support for them:

```ts
app.set('http.trustProxy', true)
```

This affects `ctx.request.protocol`, `secure`, `host` and `url`, and whether cookies are `secure` by default.

> **Warning:** Only turn this on if the proxy sets or removes both headers on every request, and clients can't reach the app directly. Otherwise clients can choose the values themselves.

## Example with nginx

```nginx
server {
  listen 443 ssl;
  http2 on;
  server_name www.example.com;

  ssl_certificate /etc/ssl/example.com.pem;
  ssl_certificate_key /etc/ssl/example.com.key;

  client_max_body_size 2m;

  proxy_http_version 1.1;
  proxy_set_header connection "";
  proxy_set_header host $host;
  proxy_set_header x-forwarded-host $host;
  proxy_set_header x-forwarded-proto $scheme;

  location / {
    proxy_pass http://127.0.0.1:3000;
  }

  location /videos {
    client_max_body_size 110m;
    proxy_pass http://127.0.0.1:3000;
  }
}
```

### Limit uploads

nginx refuses bodies over 1 MB unless you set `client_max_body_size`. In the example, only `/videos` accepts large uploads, with the same limit as the default of `http.body.maxMultipartSize`.

By default, nginx receives the whole body before it passes the request on, and stores large ones on its own disk. The app can't prevent that, so use this setting to protect the server from large uploads. Keep the [limits in the app](configuration.md#limits) too, since they also apply if a proxy passes the body straight on.

With the proxy on the same machine, listen only on the local address, so nothing else can reach the app:

```ts
createServer(await app.listener()).listen(3000, '127.0.0.1')
```

## Check the host

`ctx.request.host` comes from the client. If you use it to build links, such as in a password reset email, make sure it is one of your own. Either let the proxy only accept your domains, or check it in the first middleware:

```ts
const hosts = new Set(['example.com', 'www.example.com'])

app.use(async (ctx, next) => {
  if (!hosts.has(ctx.request.hostname)) throw new HttpError(400, 'Unknown host')
  await next()
})
```

## Report errors

By default, errors are written to `console.error`, except client errors (4xx). Add an `error` hook to send them somewhere else:

```ts
app.on('error', (error, ctx) => {
  if (error instanceof HttpError && error.status < 500) return
  logger.error({ error, path: ctx?.request.pathname })
})
```

The hook replaces the default logging, and also gets client errors.

## Stop gracefully

Let ongoing requests finish before the process exits:

```ts
const server = createServer(await app.listener()).listen(3000)

process.on('SIGTERM', () => {
  server.close()
  setInterval(() => server.closeIdleConnections(), 500).unref()
})
```

`server.close()` stops accepting new connections, and closes those that aren't in use. Clients and proxies keep connections open between requests, so the interval closes the rest as they finish. Without it, the process can stay for several seconds after the last request.

The process then exits by itself, unless something else keeps it running, such as an open database connection.
