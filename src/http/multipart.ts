import type { IncomingMessage } from 'node:http'
import { mkdtemp, open, rm, type FileHandle } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Bytes from './bytes.js'
import readChunks from './chunks.js'
import HttpError from './error.js'
import { createParams, storeParam, UrlencodedError, type NestedParams } from './urlencoded.js'

/**
 * Maximum size in bytes of the headers of a part, which only hold a name, filename and type.
 */
const MAX_HEADER_SIZE = 8 * 1024

/**
 * Maximum length of a boundary, from RFC 2046.
 */
const MAX_BOUNDARY_LENGTH = 70

/**
 * File uploaded in a multipart body, stored in a temporary file.
 *
 * The file is deleted when the response closes, so move or copy it to keep it.
 *
 * ```ts
 * const { avatar } = ctx.request.body
 * if (avatar instanceof UploadedFile) await copyFile(avatar.path, `uploads/${user.id}`)
 * ```
 */
export class UploadedFile {
  /**
   * Name of the file on the client's computer, without directories. It comes from the client,
   * so don't use it as a path.
   */
  readonly filename: string

  /**
   * Media type, such as `image/png`. It comes from the client and may not match the content.
   */
  readonly type: string

  /**
   * Size in bytes.
   */
  readonly size: number

  /**
   * Path of the temporary file.
   */
  readonly path: string

  /**
   * Describe a file that has been stored.
   *
   * @internal
   */
  constructor(filename: string, type: string, size: number, path: string) {
    this.filename = filename
    this.type = type
    this.size = size
    this.path = path
  }
}

/**
 * Limits for a multipart body, see the config keys with the same names.
 *
 * @internal
 */
export interface MultipartOptions {
  maxSize: number
  maxParams: number
  maxDepth: number
  maxFileSize: number
  maxFiles: number
  maxMultipartSize: number

  /**
   * Called when a parsed body has files, with a function that deletes them.
   */
  onFiles?: (remove: () => Promise<void>) => void
}

/**
 * Part being received. It is a file if it has a filename, and a field otherwise.
 */
interface Part {
  name: string
  filename?: string
  type: string
  size: number
  value: Bytes
  file?: { path: string; handle: FileHandle }
}

/**
 * Parse a `multipart/form-data` body, with files streamed to temporary files. Names are
 * expanded the same way as in urlencoded input.
 *
 * Files are deleted if parsing fails. Otherwise that is up to `onFiles`.
 *
 * @throws {HttpError} With status 400 if the body is malformed, and 413 if it is too large.
 * @internal
 */
export default async function parseMultipart(
  raw: IncomingMessage,
  contentType: string,
  options: MultipartOptions,
): Promise<NestedParams<string | UploadedFile>> {
  const match = /;\s*boundary=(?:"([^"]+)"|([^\s;"]+))/i.exec(contentType)
  const boundary = match?.[1] ?? match?.[2]
  if (!boundary || boundary.length > MAX_BOUNDARY_LENGTH) throw malformed()

  const { maxMultipartSize } = options
  if (Number(raw.headers['content-length']) > maxMultipartSize) throw tooLarge(maxMultipartSize)

  let size = 0
  const parser = new MultipartParser(boundary, options)
  try {
    for await (const chunk of readChunks(raw)) {
      size += chunk.length
      if (size > maxMultipartSize) throw tooLarge(maxMultipartSize)
      await parser.write(chunk)
    }
    parser.end()
  } catch (error) {
    await parser.close()
    await parser.remove()
    throw error
  }

  if (parser.hasFiles) options.onFiles?.(() => parser.remove())
  return parser.params
}

class MultipartParser {
  readonly params = createParams<string | UploadedFile>()

  readonly #delimiter: Buffer

  readonly #options: MultipartOptions

  /**
   * Input that has not been handled yet. It starts with a line break, since the delimiter
   * includes the one before it, which the first delimiter in the body may lack.
   */
  #buffer = Buffer.from('\r\n')

  /**
   * What the buffer starts with. `content` is also used for anything before the first part.
   */
  #state: 'content' | 'delimiter-end' | 'headers' | 'done' = 'content'

  #part?: Part

  #empty = true

  #partCount = 0

  #fileCount = 0

  /**
   * Size of all names and field values so far.
   */
  #fieldSize = 0

  /**
   * Directory for the files of this request, created with the first file.
   */
  #directory?: string

  constructor(boundary: string, options: MultipartOptions) {
    this.#delimiter = Buffer.from(`\r\n--${boundary}`)
    this.#options = options
  }

  get hasFiles(): boolean {
    return this.#directory !== undefined
  }

  async write(chunk: Buffer): Promise<void> {
    this.#empty = false
    this.#buffer = Buffer.concat([this.#buffer, chunk])
    while (await this.#advance()) {}
  }

  /**
   * Check that the body was complete. A request without a body is accepted.
   */
  end(): void {
    if (this.#state !== 'done' && !this.#empty) throw malformed()
  }

  /**
   * Close the file being received, if any.
   */
  async close(): Promise<void> {
    await this.#part?.file?.handle.close()
  }

  /**
   * Delete all files.
   */
  async remove(): Promise<void> {
    if (this.#directory) await rm(this.#directory, { recursive: true, force: true })
  }

  /**
   * Handle the start of the buffer. Returns false when more input is needed.
   */
  async #advance(): Promise<boolean> {
    switch (this.#state) {
      case 'content': {
        const end = this.#buffer.indexOf(this.#delimiter)
        if (end === -1) {
          // The end of the buffer may be the start of a delimiter.
          await this.#content(this.#take(this.#buffer.length - this.#delimiter.length + 1))
          return false
        }
        await this.#content(this.#take(end))
        await this.#endPart()
        this.#take(this.#delimiter.length)
        this.#state = 'delimiter-end'
        return true
      }

      case 'delimiter-end': {
        if (this.#buffer.length < 2) return false
        if (this.#buffer.toString('latin1', 0, 2) === '--') {
          this.#state = 'done'
          return true
        }
        const end = this.#find('\r\n')
        if (end === -1) return false
        if (/[^ \t]/.test(this.#take(end).toString('latin1'))) throw malformed()
        this.#state = 'headers'
        return true
      }

      case 'headers': {
        // The line break after the delimiter is still there, so this also finds empty headers.
        const end = this.#find('\r\n\r\n')
        if (end === -1) return false
        this.#startPart(decode(this.#take(end)))
        this.#take(4)
        this.#state = 'content'
        return true
      }

      case 'done':
        this.#take(this.#buffer.length)
        return false
    }
  }

  /**
   * Remove and return the given number of bytes from the start of the buffer.
   */
  #take(length: number): Buffer {
    const taken = this.#buffer.subarray(0, Math.max(length, 0))
    this.#buffer = this.#buffer.subarray(taken.length)
    return taken
  }

  /**
   * Find text near the start of the buffer. Returns -1 when more input is needed.
   */
  #find(text: string): number {
    const index = this.#buffer.indexOf(text)
    if (index > MAX_HEADER_SIZE || (index === -1 && this.#buffer.length > MAX_HEADER_SIZE)) {
      throw malformed()
    }
    return index
  }

  #startPart(headers: string): void {
    const { maxParams } = this.#options
    if (++this.#partCount > maxParams) {
      throw new UrlencodedError('limit', `Input exceeds the limit of ${maxParams} parameters`)
    }

    const disposition = /\r\ncontent-disposition:[ \t]*form-data[ \t]*(;.*)/i.exec(headers)?.[1]
    const { name, filename } = parseDisposition(disposition ?? '')
    if (name === undefined) throw malformed()

    const type = /\r\ncontent-type:[ \t]*(.*)/i.exec(headers)?.[1]?.trim()
    this.#part = {
      name,
      filename,
      type: type || 'application/octet-stream',
      size: 0,
      value: new Bytes(),
    }
    this.#addFieldSize(Buffer.byteLength(name))
  }

  async #content(bytes: Buffer): Promise<void> {
    const part = this.#part
    if (!part || bytes.length === 0) return
    part.size += bytes.length

    if (part.filename === undefined) {
      this.#addFieldSize(bytes.length)
      part.value.append(bytes)
      return
    }

    const { maxFileSize } = this.#options
    if (part.size > maxFileSize) {
      throw new HttpError(413, `Uploaded file exceeds the limit of ${maxFileSize} bytes`)
    }
    part.file ??= await this.#createFile()
    await part.file.handle.appendFile(bytes)
  }

  async #endPart(): Promise<void> {
    const part = this.#part
    if (!part) return

    const { name, filename, type, size } = part
    let value: string | UploadedFile
    if (filename === undefined) {
      value = decode(part.value.toBuffer())
    } else {
      // Browsers send a file without name and content when none has been selected.
      if (filename === '' && size === 0) {
        this.#part = undefined
        return
      }
      part.file ??= await this.#createFile()
      value = new UploadedFile(filename, type, size, part.file.path)
    }

    this.#part = undefined
    await part.file?.handle.close()
    if (name !== '') storeParam(this.params, name, value, this.#options.maxDepth)
  }

  async #createFile(): Promise<NonNullable<Part['file']>> {
    const { maxFiles } = this.#options
    if (++this.#fileCount > maxFiles) {
      throw new HttpError(413, `Request body exceeds the limit of ${maxFiles} files`)
    }
    this.#directory ??= await mkdtemp(join(tmpdir(), 'ramverk-'))
    const path = join(this.#directory, String(this.#fileCount))
    return { path, handle: await open(path, 'wx', 0o600) }
  }

  #addFieldSize(size: number): void {
    const { maxSize } = this.#options
    this.#fieldSize += size
    if (this.#fieldSize > maxSize) {
      throw new HttpError(413, `Fields exceed the limit of ${maxSize} bytes`)
    }
  }
}

/**
 * Get the name and filename from the parameters of a `content-disposition` header.
 */
function parseDisposition(parameters: string): { name?: string; filename?: string } {
  const values = new Map<string, string>()
  for (const match of parameters.matchAll(/;\s*([^\s=;"]+)=(?:"((?:\\"|[^"])*)"|([^\s;"]*))/g)) {
    const [, key = '', quoted, token = ''] = match
    values.set(key.toLowerCase(), quoted === undefined ? token : unquote(quoted))
  }
  // Some clients send a full path.
  return { name: values.get('name'), filename: values.get('filename')?.replace(/^.*[/\\]/s, '') }
}

/**
 * Undo the escaping in a quoted value. Browsers only percent-encode quotes and line breaks, and
 * some other clients put a backslash before quotes.
 */
function unquote(value: string): string {
  return value
    .replaceAll('\\"', '"')
    .replace(/%(?:22|0D|0A)/gi, (escaped) => decodeURIComponent(escaped))
}

/**
 * Decode UTF-8, and throw if it is invalid instead of replacing characters.
 */
function decode(bytes: Buffer): string {
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
  } catch {
    throw new UrlencodedError('encoding', 'Input is not valid UTF-8')
  }
}

function tooLarge(maxSize: number): HttpError {
  return new HttpError(413, `Request body exceeds the limit of ${maxSize} bytes`)
}

function malformed(): HttpError {
  return new HttpError(400, 'Request body is not valid multipart')
}
