import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import parseMultipart, { UploadedFile, type MultipartOptions } from '../../../src/http/multipart.js'
import { rawRequest } from '../../support/http.js'

const LIMITS = {
  maxSize: 1000,
  maxParams: 10,
  maxDepth: 5,
  maxFileSize: 1000,
  maxFiles: 2,
  maxMultipartSize: 20_000,
}
const TYPE = 'multipart/form-data; boundary=x-y'

function part(disposition: string, content: string, ...headers: string[]): string {
  const lines = [`content-disposition: form-data; ${disposition}`, ...headers]
  return `--x-y\r\n${lines.join('\r\n')}\r\n\r\n${content}\r\n`
}

function body(...parts: string[]): string {
  return `${parts.join('')}--x-y--\r\n`
}

describe('parseMultipart', () => {
  let directory: string

  // Each test gets its own directory for temporary files, so leftovers can be detected.
  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'ramverk-test-'))
    vi.stubEnv('TMPDIR', directory)
    vi.stubEnv('TEMP', directory)
  })

  afterEach(async () => {
    vi.unstubAllEnvs()
    await rm(directory, { recursive: true })
  })

  function parse(
    input: string | Buffer,
    options: Partial<MultipartOptions> = {},
    { type = TYPE, chunkSize = Number.POSITIVE_INFINITY } = {},
  ) {
    const raw = rawRequest({ method: 'POST' })
    const bytes = Buffer.from(input)
    for (let i = 0; i < bytes.length; i += chunkSize) raw.push(bytes.subarray(i, i + chunkSize))
    raw.push(null)
    return parseMultipart(raw, type, { ...LIMITS, ...options })
  }

  it('parses fields, with nested names', async () => {
    const params = await parse(
      body(
        part('name="user[name]"', 'Åsa'),
        part('name="user[tags][]"', 'a'),
        part('name="user[tags][]"', ''),
        part('name="text"', 'two\r\nlines\r\n--x', 'content-type: text/plain'),
      ),
    )

    expect(JSON.parse(JSON.stringify(params))).toEqual({
      user: { name: 'Åsa', tags: ['a', ''] },
      text: 'two\r\nlines\r\n--x',
    })
  })

  it.each([1, 2, 3, 7, 50])('parses input in chunks of %d bytes', async (chunkSize) => {
    const content = '\r\n--x-\r\n--\r\n\r\nå\r'
    const input = `preamble\r\n${body(
      part('name="field"', content),
      part('name="file"; filename="å.txt"', content),
    )}epilogue`

    const params = await parse(input, {}, { chunkSize })

    expect(params.field).toBe(content)
    const file = params.file as UploadedFile
    expect(file.filename).toBe('å.txt')
    expect(await readFile(file.path, 'utf8')).toBe(content)
  })

  it('stores files, and deletes them with the function given to onFiles', async () => {
    const onFiles = vi.fn<NonNullable<MultipartOptions['onFiles']>>()

    const params = await parse(
      body(
        part('name="a"; filename="a.png"', 'image', 'Content-Type: image/png'),
        part('name="b"; filename="empty"', ''),
      ),
      { onFiles },
    )

    const a = params.a as UploadedFile
    const b = params.b as UploadedFile
    expect(a).toBeInstanceOf(UploadedFile)
    expect(a).toMatchObject({ filename: 'a.png', type: 'image/png', size: 5 })
    expect(b).toMatchObject({ filename: 'empty', type: 'application/octet-stream', size: 0 })
    expect(await readFile(a.path, 'utf8')).toBe('image')
    expect(await readFile(b.path, 'utf8')).toBe('')

    expect(onFiles).toHaveBeenCalledTimes(1)
    await onFiles.mock.calls[0]?.[0]()
    expect(existsSync(a.path)).toBe(false)
    expect(await readdir(directory)).toEqual([])
  })

  it('expands nested names of files', async () => {
    const params = await parse(
      body(
        part('name="docs[][title]"', 'A'),
        part('name="docs[][file]"; filename="a"', 'a'),
        part('name="docs[][title]"', 'B'),
      ),
    )

    expect(params.docs).toEqual([{ title: 'A', file: expect.any(UploadedFile) }, { title: 'B' }])
  })

  it('leaves out a file input without a selected file', async () => {
    const onFiles = vi.fn()
    const params = await parse(body(part('name="a"; filename=""', '')), { onFiles })

    expect(Object.keys(params)).toEqual([])
    expect(onFiles).not.toHaveBeenCalled()
  })

  it.each([
    ['"C:\\\\dir\\\\a.txt"', 'a.txt'],
    ['"../../etc/passwd"', 'passwd'],
    ['"%22a%22 100%25.txt"', '"a" 100%25.txt'],
    ['"\\"a\\".txt"', '"a".txt'],
    ['"a; name=b.txt"', 'a; name=b.txt'],
    ['a.txt', 'a.txt'],
  ])('reads filename %s', async (filename, expected) => {
    const params = await parse(body(part(`name="file"; filename=${filename}`, 'a')))

    expect(params.file).toMatchObject({ filename: expected })
  })

  it('accepts a quoted boundary, an empty form and an empty body', async () => {
    const quoted = { type: 'multipart/form-data; charset=utf-8; Boundary="x-y"' }

    expect((await parse(body(part('name="a"', '1')), {}, quoted)).a).toBe('1')
    expect(Object.keys(await parse('--x-y--'))).toEqual([])
    expect(Object.keys(await parse(''))).toEqual([])
  })

  it.each([
    ['text without delimiters', 'a=1'],
    ['a missing end', part('name="a"', '1')],
    ['headers without an end', '--x-y\r\ncontent-disposition: form-data; name="a"'],
    ['text after a delimiter', '--x-yz\r\n\r\n\r\n--x-y--'],
    ['a part without headers', '--x-y\r\n\r\n1\r\n--x-y--'],
    ['a part without name', body(part('filename="a"', '1'))],
    ['headers that are too large', body(part('name="a"', '1', `x: ${'a'.repeat(9000)}`))],
  ])('refuses %s', async (_name, input) => {
    for (const chunkSize of [100, 100_000]) {
      await expect(parse(input, {}, { chunkSize })).rejects.toMatchObject({
        status: 400,
        message: 'Request body is not valid multipart',
      })
    }
  })

  it.each(['', `; boundary=${'x'.repeat(71)}`])('refuses boundary %j', async (parameter) => {
    const type = `multipart/form-data${parameter}`

    await expect(parse('', {}, { type })).rejects.toMatchObject({ status: 400 })
  })

  it.each([
    ['maxSize', 413, 4, body(part('name="a"', '1'), part('name="b"', '23'))],
    ['maxParams', 400, 1, body(part('name="a"', '1'), part('name="b"', '2'))],
    ['maxDepth', 400, 2, body(part('name="a[b][c]"', '1'))],
    ['maxFileSize', 413, 4, body(part('name="a"; filename="a"', '12345'))],
    ['maxFiles', 413, 0, body(part('name="a"; filename="a"', ''))],
  ])('limits the body by %s', async (key, status, limit, input) => {
    await expect(parse(input, { [key]: limit })).rejects.toMatchObject({ status })
    await expect(parse(input, { [key]: limit + 1 })).resolves.toBeDefined()
  })

  it('limits the size of everything together by maxMultipartSize', async () => {
    const input = body(
      part('name="a"; filename="a"', 'a'.repeat(500)),
      part('name="b"; filename="b"', 'b'.repeat(500)),
    )
    const chunked = { chunkSize: 100 }

    await expect(parse(input, { maxMultipartSize: input.length }, chunked)).resolves.toBeDefined()
    await rm(directory, { recursive: true })
    await mkdir(directory)

    await expect(
      parse(input, { maxMultipartSize: input.length - 1 }, chunked),
    ).rejects.toMatchObject({ status: 413 })
    expect(await readdir(directory)).toEqual([])
  })

  it('refuses a content-length above maxMultipartSize without reading', async () => {
    const raw = rawRequest({ method: 'POST', headers: { 'content-length': '20001' } })

    await expect(parseMultipart(raw, TYPE, LIMITS)).rejects.toMatchObject({ status: 413 })
    expect(raw.readableDidRead).toBe(false)
  })

  it('does not count files towards maxSize', async () => {
    const input = body(part('name="a"; filename="a"', 'a'.repeat(500)))

    await expect(parse(input, { maxSize: 1 })).resolves.toBeDefined()
  })

  it.each([
    ['is cut off in a file', part('name="b"; filename="b"', 'partial')],
    ['has a file above the limit', body(part('name="b"; filename="b"', 'b'.repeat(1001)))],
    ['uses a name as different types', body(part('name="a[b]"', '1'))],
  ])('deletes all files when the body %s', async (_name, rest) => {
    const onFiles = vi.fn()
    const input = part('name="a"; filename="a"', 'first') + rest

    await expect(parse(input, { onFiles }, { chunkSize: 200 })).rejects.toThrow()

    expect(await readdir(directory)).toEqual([])
    expect(onFiles).not.toHaveBeenCalled()
  })

  it('refuses invalid UTF-8 in fields, but not in files', async () => {
    const bytes = (disposition: string) => {
      const [start = '', end = ''] = body(part(disposition, '|')).split('|')
      return Buffer.concat([Buffer.from(start), Buffer.from([0xff]), Buffer.from(end)])
    }

    await expect(parse(bytes('name="a"'))).rejects.toMatchObject({ code: 'encoding' })
    await expect(parse(bytes('name="a"; filename="a"'))).resolves.toBeDefined()
  })
})
