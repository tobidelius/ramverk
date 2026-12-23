import { Bytes } from '../../../src/http/chunks.js'

describe('Bytes', () => {
  it('collects chunks of any size', () => {
    const bytes = new Bytes()
    expect(bytes.toBuffer()).toEqual(Buffer.alloc(0))

    for (const chunk of ['a', '', 'bc', 'd'.repeat(1000), 'e']) bytes.append(Buffer.from(chunk))

    expect(bytes.toBuffer().toString()).toBe(`abc${'d'.repeat(1000)}e`)
  })

  it('copies chunks, so the buffers they are part of are not kept', () => {
    const bytes = new Bytes()
    const chunk = Buffer.from('a')
    bytes.append(chunk)

    chunk.write('b')

    expect(bytes.toBuffer().toString()).toBe('a')
  })
})
