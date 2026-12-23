import { decode, parse, split } from '../../../src/router/path.js'

describe('split', () => {
  it.each([
    ['/', []],
    ['/users', ['users']],
    ['/users/', ['users']],
    ['//users///1', ['users', '1']],
  ])('splits %j', (path, segments) => {
    expect(split(path)).toEqual(segments)
  })
})

describe('decode', () => {
  it.each([
    ['a%20b', 'a b'],
    ['%C3%A5', 'å'],
    ['a%2Fb', 'a/b'],
    ['100%', '100%'],
    ['%FF', '%FF'],
  ])('decodes %j', (segment, text) => {
    expect(decode(segment)).toBe(text)
  })
})

describe('parse', () => {
  it('parses every kind of segment', () => {
    expect(parse('/users/:id/files/*path')).toEqual([
      { type: 'static', value: 'users' },
      { type: 'param', name: 'id' },
      { type: 'static', value: 'files' },
      { type: 'wildcard', name: 'path' },
    ])
    expect(parse('/')).toEqual([])
  })

  it.each([
    ['', 'must start with "/"'],
    ['users', 'must start with "/"'],
    ['/:', 'invalid name ":"'],
    ['/*', 'invalid name "*"'],
    ['/:a-b', 'invalid name ":a-b"'],
    ['/:id/:id', 'uses the name "id" twice'],
    ['/:id/*id', 'uses the name "id" twice'],
    ['/*path/edit', 'must end with its wildcard "*path"'],
  ])('refuses %j', (pattern, message) => {
    expect(() => parse(pattern)).toThrow(message)
  })
})
