import { createReadStream, statSync, type Stats } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import { extname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Middleware } from '../compose.js'
import type Context from '../http/context.js'
import HttpError from '../http/error.js'
import MEDIA_TYPES from '../http/media-types.js'
import { decode, split } from '../router/path.js'

/**
 * Size in bytes up to which files are read at once, which is faster than streaming them.
 */
const MAX_READ_SIZE = 64 * 1024

/**
 * Settings for `serveStatic()`.
 */
export interface StaticOptions {
  /**
   * Path the files are served below, such as `/assets`. Defaults to `/`. It is not part of the
   * path in the directory, so `/assets/app.css` is the file `app.css`.
   */
  prefix?: string

  /**
   * Value of the `cache-control` header, or a function that gets it from the path of the file in
   * the directory, such as `css/app.css`. Without it, or if the function returns undefined, the
   * default of the app is used.
   */
  cacheControl?: string | ((path: string) => string | undefined)

  /**
   * File to serve for a directory, or false for none. Defaults to `index.html`.
   */
  index?: string | false

  /**
   * Whether to serve files and directories with a name that starts with a dot. Defaults to
   * false, since those are often private, such as `.env`.
   */
  dotfiles?: boolean

  /**
   * Media types by file extension without the dot, in addition to the built-in ones.
   */
  types?: Record<string, string>
}

/**
 * Create middleware that serves the files in a directory.
 *
 * It answers GET and HEAD requests for files that exist, and leaves everything else to the next
 * middleware. Symbolic links are followed, also out of the directory. A relative directory is
 * relative to where the process was started.
 *
 * ```ts
 * import { serveStatic } from 'ramverk/middleware/serve-static'
 *
 * app.use(serveStatic('public'))
 * app.use(serveStatic('dist/assets', {
 *   prefix: '/assets',
 *   cacheControl: 'public, max-age=31536000, immutable',
 * }))
 * ```
 *
 * @throws {Error} When the directory doesn't exist, or the prefix doesn't start with `/`.
 */
export function serveStatic(directory: string | URL, options: StaticOptions = {}): Middleware {
  const { prefix = '/', cacheControl, index = 'index.html', dotfiles = false } = options
  const root = resolve(directory instanceof URL ? fileURLToPath(directory) : directory)
  if (!statSync(root).isDirectory()) throw new Error(`"${root}" is not a directory`)
  if (!prefix.startsWith('/')) throw new Error(`Prefix "${prefix}" must start with "/"`)

  const base = split(prefix)
  const types = new Map(Object.entries({ ...MEDIA_TYPES, ...options.types }))

  return async (ctx, next) => {
    const { method, pathname } = ctx.request
    if (method !== 'GET' && method !== 'HEAD') return next()

    const names = resolveNames(pathname, base, dotfiles)
    if (!names) return next()

    let stats = await find(join(root, ...names))
    if (stats?.isDirectory() && index !== false) {
      const file = await find(join(root, ...names, index))
      if (file?.isFile() && !pathname.endsWith('/')) return redirect(ctx)
      names.push(index)
      stats = file
    } else if (pathname.endsWith('/')) {
      return next()
    }
    if (!stats?.isFile()) return next()

    const path = names.join('/')
    const control = typeof cacheControl === 'function' ? cacheControl(path) : cacheControl
    if (control !== undefined) ctx.response.set('cache-control', control)

    const type = types.get(extname(path).slice(1).toLowerCase()) ?? 'application/octet-stream'
    await send(ctx, join(root, ...names), stats, type)
  }
}

/**
 * Get the names of the directories and file that a path leads to, or undefined if it is outside
 * the prefix or not allowed.
 */
function resolveNames(pathname: string, base: string[], dotfiles: boolean): string[] | undefined {
  if (!pathname.startsWith('/')) return undefined
  const names = split(pathname).map(decode)
  if (base.some((name, index) => names[index] !== name)) return undefined

  const rest = names.slice(base.length)
  const allowed = rest.every(
    (name) =>
      name !== '.' && name !== '..' && !/[/\\\0]/.test(name) && (dotfiles || !name.startsWith('.')),
  )
  return allowed ? rest : undefined
}

/**
 * Get information about a file, or undefined if it doesn't exist.
 */
async function find(path: string): Promise<Stats | undefined> {
  try {
    return await stat(path)
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException
    if (code === 'ENOENT' || code === 'ENOTDIR' || code === 'ENAMETOOLONG') return undefined
    throw error
  }
}

/**
 * Redirect to the same path with a slash at the end, since relative links in the index file
 * would otherwise lead to the wrong place.
 */
function redirect(ctx: Context): void {
  const { path, pathname } = ctx.request
  // Built from the segments, since browsers read a path that starts with `//` as another host.
  ctx.redirect(`/${split(pathname).join('/')}/${path.slice(pathname.length)}`, 301)
}

/**
 * Prepare a response with a file, or the part of it that the client asks for.
 */
async function send(ctx: Context, path: string, stats: Stats, type: string): Promise<void> {
  const { request, response } = ctx
  const { size, mtime } = stats
  const etag = `"${size.toString(16)}-${mtime.getTime().toString(16)}"`
  const modified = mtime.toUTCString()

  response.set('etag', etag).set('last-modified', modified).set('accept-ranges', 'bytes')
  if (ctx.fresh) return

  // Without `nosniff`, browsers could run a file as a script, whatever its type says.
  response.set('content-type', type).set('x-content-type-options', 'nosniff')
  if (request.method === 'HEAD') {
    response.set('content-length', size)
    return
  }
  // The client may have the start of an older version, which can't be continued with this one.
  const condition = request.get('if-range')
  const current = condition === undefined || condition === etag || condition === modified
  const range = current && size > 0 ? parseRange(request.get('range') ?? '', size) : undefined
  const { start, end } = range ?? { start: 0, end: size - 1 }

  if (range) {
    response.status = 206
    response.set('content-range', `bytes ${start}-${end}/${size}`)
  }
  if (size <= MAX_READ_SIZE) {
    const bytes = await readFile(path)
    response.body = range ? bytes.subarray(start, end + 1) : bytes
    return
  }
  response.body = createReadStream(path, { start, end })
  response.set('content-length', end - start + 1)
}

/**
 * Parse a `range` header. Returns undefined if the whole file should be sent, which is also
 * allowed for several ranges at once.
 *
 * @throws {HttpError} With status 416 if the range is outside the file.
 */
function parseRange(header: string, size: number): { start: number; end: number } | undefined {
  const [, first = '', last = ''] = /^bytes=(\d*)-(\d*)$/i.exec(header.trim()) ?? []
  if (first === '' && last === '') return undefined
  if (first !== '' && last !== '' && Number(first) > Number(last)) return undefined

  // Without a first position, the last one is instead the number of bytes from the end.
  const start = first === '' ? Math.max(size - Number(last), 0) : Number(first)
  const end = first === '' || last === '' ? size - 1 : Math.min(Number(last), size - 1)
  if (start >= size) {
    throw new HttpError(416, undefined, { headers: { 'content-range': `bytes */${size}` } })
  }
  return { start, end }
}
