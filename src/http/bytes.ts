/**
 * Bytes collected from many chunks.
 *
 * Copies every chunk. Keeping the chunks instead would keep the buffers they are part of, so a
 * client could fill the memory by sending a few bytes at a time.
 *
 * @internal
 */
export default class Bytes {
  #buffer = Buffer.alloc(0)

  #length = 0

  /**
   * Add a chunk to the end.
   */
  append(chunk: Uint8Array): void {
    const length = this.#length + chunk.length
    if (length > this.#buffer.length) {
      const grown = Buffer.allocUnsafe(Math.max(length, this.#buffer.length * 2))
      grown.set(this.#buffer.subarray(0, this.#length))
      this.#buffer = grown
    }
    this.#buffer.set(chunk, this.#length)
    this.#length = length
  }

  /**
   * Get everything added so far.
   */
  toBuffer(): Buffer {
    return this.#buffer.subarray(0, this.#length)
  }
}
