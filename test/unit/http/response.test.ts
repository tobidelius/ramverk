import { Readable } from 'node:stream'
import Response from '../../../src/http/response.js'
import { rawResponse } from '../../support/http.js'

describe('Response', () => {
  it('reads and writes the status of the raw response', () => {
    const raw = rawResponse()
    const response = new Response(raw)
    expect(response.raw).toBe(raw)
    expect(response.status).toBe(200)

    response.status = 404

    expect(response.status).toBe(404)
    expect(raw.statusCode).toBe(404)
  })

  describe('headers', () => {
    it('sets, reads and removes headers by case-insensitive name', () => {
      const response = new Response(rawResponse())

      expect(response.set('X-Name', 'a').set('X-Name', 'b')).toBe(response)
      expect(response.get('x-name')).toBe('b')
      expect(response.has('x-NAME')).toBe(true)
      expect(response.headers).toEqual({ 'x-name': 'b' })

      expect(response.remove('x-name')).toBe(response)
      expect(response.has('X-Name')).toBe(false)
      expect(response.get('X-Name')).toBeUndefined()
    })

    it('appends to existing values', () => {
      const response = new Response(rawResponse())

      expect(response.append('set-cookie', 'a=1').append('set-cookie', ['b=2', 'c=3'])).toBe(
        response,
      )
      expect(response.get('set-cookie')).toEqual(['a=1', 'b=2', 'c=3'])
    })

    it('can not change once sent', () => {
      const response = new Response(rawResponse())
      expect(response.headersSent).toBe(false)

      response.raw.flushHeaders()

      expect(response.headersSent).toBe(true)
      expect(() => response.set('x-name', 'a')).toThrow()
      expect(() => response.append('x-name', 'a')).toThrow()
      expect(() => response.remove('x-name')).toThrow()
    })
  })

  describe('body', () => {
    it('defaults to null and keeps what it is given', () => {
      const response = new Response(rawResponse())
      expect(response.body).toBeNull()

      for (const body of ['text', Buffer.from('bytes'), Readable.from(['stream']), null]) {
        response.body = body
        expect(response.body).toBe(body)
      }
    })

    it('removes content-length of the old body, but keeps other headers', () => {
      const response = new Response(rawResponse())
      response.set('content-length', 3).set('content-type', 'text/plain')

      response.body = 'longer'

      expect(response.has('content-length')).toBe(false)
      expect(response.get('content-type')).toBe('text/plain')
    })

    it('can be set after the headers have been sent', () => {
      const response = new Response(rawResponse())
      response.raw.flushHeaders()

      response.body = 'late'

      expect(response.body).toBe('late')
    })
  })

  describe('stream body', () => {
    it('destroys every stream when the response closes, also replaced ones', () => {
      const response = new Response(rawResponse())
      const first = Readable.from(['a'])
      const second = Readable.from(['b'])
      response.body = first
      response.body = second
      response.body = 'text'
      expect(first.destroyed).toBe(false)
      expect(second.destroyed).toBe(false)

      response.raw.emit('close')

      expect(first.destroyed).toBe(true)
      expect(second.destroyed).toBe(true)
    })

    it('destroys a stream set after the response was destroyed', () => {
      const response = new Response(rawResponse())
      response.raw.destroy()
      const stream = Readable.from(['a'])

      response.body = stream

      expect(stream.destroyed).toBe(true)
    })

    it('survives a stream that fails before it is sent', async () => {
      const response = new Response(rawResponse())
      const stream = new Readable({ read() {} })
      const error = new Error('disk failure')
      response.body = stream

      stream.destroy(error)
      await new Promise((resolve) => stream.once('close', resolve))

      expect(stream.errored).toBe(error)
    })

    it('adds listeners only once per stream and response', () => {
      const response = new Response(rawResponse())
      const stream = Readable.from(['a'])
      const closeListeners = response.raw.listenerCount('close')
      const errorListeners = stream.listenerCount('error')

      response.body = stream
      response.body = stream
      response.body = Readable.from(['b'])

      expect(stream.listenerCount('error')).toBe(errorListeners + 1)
      expect(response.raw.listenerCount('close')).toBe(closeListeners + 1)
    })
  })
})
