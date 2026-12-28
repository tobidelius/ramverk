import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import Ejs, { compile } from '../../src/ejs.js'

describe('compile', () => {
  it.each<[string, object, string]>([
    ['', {}, ''],
    ['plain "text" `a` \\n\n', {}, 'plain "text" `a` \\n\n'],
    ['<%= a %>', { a: `<a href="b" c='d'>&` }, '&lt;a href=&#34;b&#34; c=&#39;d&#39;&gt;&amp;'],
    ['<%- a %>', { a: '<b>&</b>' }, '<b>&</b>'],
    ['<%= a %>|<%- a %>', { a: null }, '|'],
    ['<%= a %>|<%- a %>', { a: undefined }, '|'],
    ['<%= a %>|<%- b %>', { a: 0, b: false }, '0|false'],
    ['<%= a; %>', { a: 1 }, '1'],
    ['<%= a, b %>', { a: 1, b: 2 }, '2'],
    ['<%=a%>', { a: 1 }, '1'],
    ['<%= a // why %>!', { a: 1 }, '1!'],
    ['<% const b = a // why %><%= b %>', { a: 1 }, '1'],
    ['a<%# <%= b %>c', {}, 'ac'],
    ['<%% a %%>', {}, '<% a %>'],
    ['<% if (a) { %>yes<% } else { %>no<% } %>', { a: false }, 'no'],
    ['<% for (const b of a) { %><%= b %>,<% } %>', { a: [1, 2] }, '1,2,'],
    ['<% a.forEach((b) => { %><%= b %><% }) %>', { a: [1, 2] }, '12'],
    ['<% if (a) { %>yes<% } %><% else { %>no<% } %>', { a: false }, 'no'],
    ['<% let b = a %><% b++ %><% b++ %><%= b %><% b++ %>', { a: 1 }, '3'],
    ['<% let i = 2; while (i--) { %>x<% } %>', {}, 'xx'],
  ])('renders %j with %j', (source, locals, expected) => {
    expect(compile(source)(locals)).toBe(expected)
  })

  it.each([
    ['a\n<% 1 -%>\nb', 'a\nb'],
    ['a\r\n<% 1 -%>\r\nb', 'a\r\nb'],
    ['a\n<% 1 -%>  \nb', 'a\n  \nb'],
    ['a\n  <%_ 1 _%>  \nb', 'a\nb'],
    ['a  <%_ 1 %>\n', 'a\n'],
    ['<%= 1 -%>\n\n', '1\n'],
    ['<%# a -%>\nb', 'b'],
  ])('trims whitespace in %j', (source, expected) => {
    expect(compile(source)()).toBe(expected)
  })

  describe('variables', () => {
    it('throws for names that do not exist, except in locals', () => {
      expect(() => compile('<%= nmae %>')({ name: 'a' })).toThrow('nmae is not defined')
      expect(compile('[<%= locals.name %>]')()).toBe('[]')
    })

    it('can be rendered with different data each time', () => {
      const render = compile('<%= typeof a %> <%= typeof b %>')

      expect(render({ a: 1 })).toBe('number undefined')
      expect(render({ b: 'x', other: 1 })).toBe('undefined string')
      expect(render({ a: 1, b: 1 })).toBe('number number')
      expect(render()).toBe('undefined undefined')
    })

    it('lets templates declare variables with the same name', () => {
      expect(compile('<% const a = locals.a + 1 %><%= a %>')({ a: 1 })).toBe('2')
      expect(compile('<% var a = a + 1 %><%= a %>')({ a: 1 })).toBe('2')
    })

    it('leaves out names that are not variables, but keeps them in locals', () => {
      const locals = { class: 'a', 'b-c': 'd', include: 'e', '1;throw 1': 'f', å: 'g' }
      const source = "<%= locals.class + locals['b-c'] + locals.include + å %>"

      expect(compile(source)(locals)).toBe('adeg')
    })

    it('never runs names in the data as code', () => {
      const name = 'a=globalThis.hacked=1,b'

      compile(`<%= locals %> ${name} <% ${JSON.stringify(name)} %>`)({ [name]: 1 })

      expect(globalThis).not.toHaveProperty('hacked')
    })

    it('keeps working with more combinations than it stores', () => {
      const names = Array.from({ length: 200 }, (_, index) => `v${index}`)
      const render = compile(`<% if (0) [${names}] %><%= Object.values(locals)[0] %>`)

      for (const name of names) expect(render({ [name]: name })).toBe(name)
    })
  })

  describe('errors', () => {
    const position = (error: unknown) => /page\.ejs:\d+/.exec((error as Error).stack ?? '')?.[0]

    function failure(source: string, locals = {}): unknown {
      try {
        compile(source, 'page.ejs')(locals)
      } catch (error) {
        return error
      }
      throw new Error('Did not fail')
    }

    it.each([
      ['<%= fail %>', 1],
      ['a\nb\n<%= fail %>', 3],
      ['<%# a\nb -%>\n<%= fail %>', 3],
      ['<% 1 -%>\n<% 1 _%>  \n<%= fail %>', 3],
      ['<%\n1\n%>\n<%= fail %>', 4],
      ['<% 1 // a %>\n<% 1 // b %>\n<%= fail %>', 3],
      ['<% 1 %><% 1 %><% 1 %>\n\n<%= fail %>', 3],
      ['<%=\n1\n%>\r\n<%=\nfail %>', 5],
    ])('gives the line in %j', (source, line) => {
      expect(position(failure(source))).toBe(`page.ejs:${line}`)
    })

    it('gives the line of invalid code in the message', () => {
      const error = failure('a\n<% const = 1 %>')

      expect(error).toBeInstanceOf(SyntaxError)
      expect((error as Error).message).toMatch(/\(page\.ejs:2\)$/)
    })

    it('refuses tags that are not closed', () => {
      expect(() => compile('a\n<%= b', 'page.ejs')).toThrow('Tag is not closed (page.ejs:2)')
    })
  })

  it('does not support include and layout', () => {
    expect(() => compile("<%- include('a') %>")()).toThrow('can not use include() or layout()')
    expect(() => compile("<% layout('a') %>")()).toThrow('can not use include() or layout()')
  })
})

describe('Ejs', () => {
  let root: string

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'ramverk-ejs-'))
  })

  afterEach(() => {
    rmSync(root, { recursive: true, force: true })
  })

  function write(files: Record<string, string>): void {
    for (const [name, content] of Object.entries(files)) {
      mkdirSync(dirname(join(root, name)), { recursive: true })
      writeFileSync(join(root, name), content)
    }
  }

  const engine = (options = {}) => new Ejs({ paths: [join(root, 'views')], ...options })

  describe('finding templates', () => {
    it('uses the first directory that has the template', () => {
      write({ 'views/a.ejs': 'app a', 'other/a.ejs': 'other a', 'other/b.ejs': 'other b' })
      const views = engine({ paths: [join(root, 'views'), join(root, 'other')] })

      expect(views.render('a')).toBe('app a')
      expect(views.render('b')).toBe('other b')
      expect(views.render('b.ejs')).toBe('other b')
      expect(engine({ paths: [pathToFileURL(join(root, 'other'))] }).render('a')).toBe('other a')
    })

    it('tells where it looked for a template that does not exist', () => {
      expect(() => engine().render('missing')).toThrow(
        `Template "missing" was not found in ${join(root, 'views')}`,
      )
    })

    it.each(['../secret', 'a/../../secret', '/etc/passwd', '..', '..\\secret', 'a\0'])(
      'refuses %j',
      (name) => {
        write({ 'secret.ejs': 'secret', 'views/a.ejs': `<%- include(${JSON.stringify(name)}) %>` })

        expect(() => engine().render(name)).toThrow('Invalid template name')
        expect(() => engine().render('a')).toThrow('Invalid template name')
      },
    )

    it('reads files again only without cache', () => {
      write({ 'views/a.ejs': 'one' })
      const cached = engine()
      const fresh = engine({ cache: false })
      expect([cached.render('a'), fresh.render('a')]).toEqual(['one', 'one'])

      write({ 'views/a.ejs': 'two' })

      expect([cached.render('a'), fresh.render('a')]).toEqual(['one', 'two'])
    })
  })

  describe('include', () => {
    it('passes on the data, and adds to it only for the included template', () => {
      write({
        'views/a.ejs': "<%- include('b', { y: 2 }) %> <%= x %><%= typeof y %> <%- include('b') %>",
        'views/b.ejs': '<%= x %><%= locals.y %>',
      })

      expect(engine().render('a', { x: 1 })).toBe('12 1undefined 1')
    })

    it('finds templates relative to the one that includes them', () => {
      write({
        'views/posts/show.ejs': "<%- include('./item') %><%- include('../nav') %>",
        'views/posts/item.ejs': 'item ',
        'views/nav.ejs': 'nav',
      })

      expect(engine().render('posts/show')).toBe('item nav')
    })

    it('does not use the default layout', () => {
      write({
        'views/a.ejs': "<%- include('b') %>",
        'views/b.ejs': 'b',
        'views/main.ejs': '[<%- body %>]',
      })

      expect(engine({ layout: 'main' }).render('a')).toBe('[b]')
    })
  })

  describe('layout', () => {
    beforeEach(() => {
      write({
        'views/plain.ejs': '<p>',
        'views/page.ejs': "<% layout('main', { title: name + '!' }) -%>\n<p><%= name %></p>",
        'views/main.ejs': '<%= locals.title %>|<%- body %>|<%= locals.name %>',
        'views/other.ejs': 'other <%- body %> <%= locals.title %>',
      })
    })

    it('puts the template in the layout it chooses, with data from both', () => {
      expect(engine().render('page', { name: 'Ada' })).toBe('Ada!|<p>Ada</p>|Ada')
    })

    it('uses the default for templates that do not choose', () => {
      const views = engine({ layout: 'other' })

      expect(views.render('plain')).toBe('other <p> ')
      expect(views.render('page', { name: 'Ada' })).toBe('Ada!|<p>Ada</p>|Ada')
    })

    it('can be replaced or turned off when rendering', () => {
      const views = engine({ layout: 'main' })

      expect(views.render('page', { name: 'Ada' }, { layout: 'other' })).toBe(
        'other <p>Ada</p> Ada!',
      )
      expect(views.render('page', { name: 'Ada' }, { layout: false })).toBe('<p>Ada</p>')
      expect(views.render('plain', {}, { layout: false })).toBe('<p>')
    })

    it('can be nested, and relative to the template', () => {
      write({
        'views/admin/page.ejs': "<% layout('./layout') %>page",
        'views/admin/layout.ejs': "<% layout('../main', { title: 'Admin' }) %>(<%- body %>)",
      })

      expect(engine({ layout: 'other' }).render('admin/page')).toBe('Admin|(page)|')
    })
  })

  it('gives the file and line of errors in included templates', () => {
    write({ 'views/a.ejs': "<%- include('b') %>", 'views/b.ejs': '\n<%= missing.name %>' })

    try {
      engine().render('a')
      expect.unreachable()
    } catch (error) {
      expect((error as Error).stack).toContain(`${join(root, 'views/b.ejs')}:2`)
    }
  })
})
