import HttpError from '../../../src/http/error.js'

describe('HttpError', () => {
  it('defaults the message to the status text', () => {
    const error = new HttpError(404)

    expect(error).toBeInstanceOf(Error)
    expect(error.name).toBe('HttpError')
    expect(error.status).toBe(404)
    expect(error.message).toBe('Not Found')
    expect(error.headers).toEqual({})
  })

  it('uses a generic message for a status without a text', () => {
    expect(new HttpError(499).message).toBe('Error')
  })

  it('keeps the message, headers and cause it is given', () => {
    const cause = new Error('timeout')
    const headers = { 'retry-after': 30 }
    const error = new HttpError(503, 'Try again later', { cause, headers })

    expect(error.message).toBe('Try again later')
    expect(error.cause).toBe(cause)
    expect(error.headers).toEqual({ 'retry-after': 30 })
  })

  it('exposes client errors but not server errors', () => {
    expect(new HttpError(400).expose).toBe(true)
    expect(new HttpError(499).expose).toBe(true)
    expect(new HttpError(500).expose).toBe(false)
    expect(new HttpError(599).expose).toBe(false)
  })

  it('lets expose be overridden', () => {
    expect(new HttpError(400, undefined, { expose: false }).expose).toBe(false)
    expect(new HttpError(500, undefined, { expose: true }).expose).toBe(true)
  })

  it.each([200, 399, 600, 404.5, Number.NaN])('refuses status %d', (status) => {
    expect(() => new HttpError(status)).toThrow(RangeError)
  })
})
