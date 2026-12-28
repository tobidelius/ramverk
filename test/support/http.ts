import { IncomingMessage, ServerResponse } from 'node:http'
import { Socket } from 'node:net'
import Application from '../../src/application.js'
import Context from '../../src/http/context.js'
import Routes from '../../src/router/routes.js'

export interface RawRequestOptions {
  method?: string
  url?: string
  /** Keyed by lowercase name, the way Node's parser stores them. */
  headers?: IncomingMessage['headers']
  encrypted?: boolean
}

/**
 * Create a raw Node request without opening a connection.
 */
export function rawRequest(options: RawRequestOptions = {}): IncomingMessage {
  const socket = Object.assign(new Socket(), { encrypted: options.encrypted ?? false })
  const raw = new IncomingMessage(socket)
  raw.method = options.method ?? 'GET'
  raw.url = options.url ?? '/'
  raw.headers = options.headers ?? { host: 'example.com' }
  return raw
}

/**
 * Create a raw Node response without opening a connection.
 */
export function rawResponse(): ServerResponse {
  return new ServerResponse(rawRequest())
}

/**
 * Look up a route in an app without any.
 */
export const withoutRoute = () => new Routes().resolve('GET', '/')

export function createContext(
  options: RawRequestOptions = {},
  app: Application = new Application(),
): Context {
  return new Context(app, rawRequest(options), rawResponse(), withoutRoute)
}
