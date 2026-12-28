import * as ramverk from '../../src/index.js'

describe('index', () => {
  it('exports the public API and nothing internal', () => {
    expect(Object.keys(ramverk).sort()).toEqual([
      'Application',
      'Ejs',
      'HttpError',
      'Routes',
      'Store',
      'UploadedFile',
      'UrlencodedError',
      'compose',
      'config',
      'state',
      'storeKey',
    ])
  })
})
