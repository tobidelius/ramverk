import type { IncomingMessage } from 'node:http'
import Bytes from './bytes.js'
import readChunks from './chunks.js'
import HttpError from './error.js'
import parseMultipart, { type MultipartOptions, type UploadedFile } from './multipart.js'
import type Request from './request.js'
import parseUrlencoded, { createParams, UrlencodedError, type NestedParams } from './urlencoded.js'

/**
 * Parsed request body. Values are strings or uploaded files in forms, and can also be numbers and
 * booleans in JSON. The objects have no prototype, so any name is safe to use as key.
 */
export type BodyParams = NestedParams<string | number | boolean | UploadedFile>

/**
 * JSON media types, including those with a suffix such as `application/vnd.api+json`.
 */
const JSON_TYPE = /^application\/(?:[^/]+\+)?json$/

/**
 * Read and parse the body of a request, based on its `content-type`.
 *
 * Other types than urlencoded, multipart and JSON give an empty result and are left unread, so
 * middleware can read them from the raw request.
 *
 * @throws {HttpError} With status 400 if the body is malformed, 413 if it is too large, and 415
 * if it is compressed.
 * @internal
 */
export default async function parseBody(
  request: Request,
  options: MultipartOptions,
): Promise<BodyParams> {
  const contentType = request.get('content-type') ?? ''
  const type = contentType.split(';', 1)[0]?.trim().toLowerCase() ?? ''
  const isForm = type === 'application/x-www-form-urlencoded'
  const isMultipart = type === 'multipart/form-data'
  if (!isForm && !isMultipart && !JSON_TYPE.test(type)) return createParams()

  const encoding = request.get('content-encoding')?.toLowerCase() ?? 'identity'
  if (encoding !== 'identity') {
    throw new HttpError(415, `Unsupported content-encoding "${encoding}"`)
  }

  if (isMultipart) return parseMultipart(request.raw, contentType, options)

  const { maxSize } = options
  if (Number(request.get('content-length')) > maxSize) throw tooLarge(maxSize)

  const bytes = await read(request.raw, maxSize)
  if (bytes.length === 0) return createParams()
  return isForm ? parseForm(bytes, options) : parseJson(bytes)
}

function parseForm(bytes: Buffer, options: MultipartOptions): BodyParams {
  let text: string
  try {
    text = decode(bytes)
  } catch {
    throw new UrlencodedError('encoding', 'Input is not valid UTF-8')
  }
  return parseUrlencoded(text, options)
}

/**
 * Parse JSON. Anything but an object is stored under `_json`, the same way as in Ruby on Rails,
 * so the body is always an object.
 */
function parseJson(bytes: Buffer): BodyParams {
  let value: unknown
  try {
    value = JSON.parse(decode(bytes), (_key, value) =>
      isObject(value) ? Object.setPrototypeOf(value, null) : value,
    )
  } catch (cause) {
    throw new HttpError(400, 'Request body is not valid JSON', { cause })
  }

  if (isObject(value)) return value as BodyParams
  const params: BodyParams = createParams()
  params._json = value as BodyParams[string]
  return params
}

function isObject(value: unknown): value is object {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Decode UTF-8, and throw if it is invalid instead of replacing characters.
 */
function decode(bytes: Buffer): string {
  return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
}

/**
 * Read a whole request into memory.
 */
async function read(raw: IncomingMessage, maxSize: number): Promise<Buffer> {
  const bytes = new Bytes()
  let size = 0
  for await (const chunk of readChunks(raw)) {
    size += chunk.length
    if (size > maxSize) throw tooLarge(maxSize)
    bytes.append(chunk)
  }
  return bytes.toBuffer()
}

function tooLarge(maxSize: number): HttpError {
  return new HttpError(413, `Request body exceeds the limit of ${maxSize} bytes`)
}
