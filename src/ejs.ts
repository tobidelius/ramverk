import { readFileSync } from 'node:fs'
import { join, posix } from 'node:path'
import { fileURLToPath } from 'node:url'
import { compileFunction } from 'node:vm'

/**
 * Settings for an `Ejs` engine.
 */
export interface EjsOptions {
  /**
   * Directories with templates. A template is taken from the first one that has it, so an app can
   * replace the templates of a package by putting its own directory first.
   */
  paths: readonly (string | URL)[]

  /**
   * Whether templates are only read once. Defaults to true. Turn it off in development, so
   * changes show without a restart.
   */
  cache?: boolean

  /**
   * Layout for templates that don't choose one themselves. Defaults to none.
   */
  layout?: string | false
}

/**
 * Settings for rendering a template.
 */
export interface RenderOptions {
  /**
   * Layout to use instead of the one the template chooses or the default, or false for none.
   */
  layout?: string | false
}

/**
 * Layout chosen by a template while it runs.
 */
interface Page {
  layout?: string
  data?: object
}

/**
 * Render another template, from inside one that has `locals`.
 */
type Include = (name: string, data: object | undefined, locals: object) => string

type Compiled = (
  locals: object,
  escapeHtml: (value: unknown) => string,
  text: (value: unknown) => string,
  include: Include,
  page: Page,
) => string

/**
 * Words that can't be variable names, and names that mean something else in templates. Data with
 * such a name is still available in `locals`.
 */
const RESERVED = new Set(
  (
    'arguments await break case catch class const continue debugger default delete do else enum ' +
    'eval export extends false finally for function if implements import in instanceof interface ' +
    'let new null package private protected public return static super switch this throw true try ' +
    'typeof var void while with yield ' +
    'locals include layout __out __escape __text __include __page'
  ).split(' '),
)

/**
 * Maximum number of functions kept for a template, one for each combination of variables. More
 * than a few means that names come from outside, which would otherwise fill the memory.
 */
const MAX_VARIANTS = 50

/**
 * Template engine for EJS: text with JavaScript in tags.
 *
 * - `<%= value %>` writes a value, escaped for HTML.
 * - `<%- value %>` writes a value as it is. Never use it for text from users.
 * - `<% code %>` runs code, such as a loop.
 * - `<%# comment %>` is left out.
 * - `<%%` and `%%>` write `<%` and `%>`.
 * - `-%>` also removes the line break after the tag. `<%_` removes the spaces before the tag, and
 *   `_%>` the spaces and line break after it.
 *
 * Data is available as variables. Using one that doesn't exist throws, so write
 * `locals.name` if it is optional.
 *
 * Templates can use two functions. `include(name, data)` renders another template, with the same
 * data and any that is added. `layout(name, data)` puts the result in another template, which
 * writes it with `<%- body %>`. Names are relative to `paths`, or to the template if they start
 * with `./` or `../`.
 *
 * ```ts
 * const views = new Ejs({ paths: ['views'], layout: 'application' })
 *
 * views.render('posts/show', { post }) // views/posts/show.ejs in views/application.ejs
 * views.render('posts/show', { post }, { layout: false })
 * ```
 *
 * Templates are code, so never create one from what a user has written.
 */
export default class Ejs {
  readonly #paths: readonly string[]

  readonly #cache: boolean

  readonly #layout: string | false

  /**
   * Templates that have been read, by name.
   */
  readonly #templates = new Map<string, Template>()

  constructor({ paths, cache = true, layout = false }: EjsOptions) {
    this.#paths = paths.map((path) => (path instanceof URL ? fileURLToPath(path) : path))
    this.#cache = cache
    this.#layout = layout
  }

  /**
   * Render a template with data.
   *
   * @throws {Error} When a template doesn't exist or its name is invalid.
   * @throws {SyntaxError} When the code in a template is invalid.
   */
  render(name: string, locals: object = {}, options: RenderOptions = {}): string {
    return this.#render(normalize(name), locals, options.layout, this.#layout)
  }

  /**
   * Render a template and the layouts around it. `forced` is used whatever the template chooses.
   */
  #render(
    name: string,
    locals: object,
    forced?: string | false,
    fallback: string | false = false,
  ): string {
    const page: Page = {}
    const include: Include = (other, data, current) =>
      this.#render(normalize(other, name), data ? { ...current, ...data } : current)
    const body = this.#load(name).render(locals, include, page)

    const layout = forced ?? page.layout ?? fallback
    if (layout === false) return body
    // Only a name in the template itself can be relative to it.
    const layoutName = normalize(layout, layout === page.layout ? name : undefined)
    return this.#render(layoutName, { ...locals, ...page.data, body })
  }

  #load(name: string): Template {
    const cached = this.#templates.get(name)
    if (cached && this.#cache) return cached

    const file = name.endsWith('.ejs') ? name : `${name}.ejs`
    for (const directory of this.#paths) {
      const path = join(directory, file)
      const source = read(path)
      if (source === undefined) continue
      if (cached?.source === source && cached.filename === path) return cached

      const template = new Template(source, path)
      this.#templates.set(name, template)
      return template
    }
    throw new Error(`Template "${name}" was not found in ${this.#paths.join(', ')}`)
  }
}

/**
 * Compile a template from text, without support for `include()` and `layout()`.
 *
 * ```ts
 * const hello = compile('Hello <%= name %>')
 * hello({ name: 'Ada' }) // 'Hello Ada'
 * ```
 *
 * @throws {SyntaxError} When a tag is not closed. Other invalid code throws when it is rendered.
 */
export function compile(source: string, filename = 'template.ejs'): (locals?: object) => string {
  const template = new Template(source, filename)
  const unsupported = () => {
    throw new Error('Templates compiled from text can not use include() or layout()')
  }
  return (locals = {}) => {
    const page: Page = {}
    const result = template.render(locals, unsupported, page)
    return page.layout === undefined ? result : unsupported()
  }
}

/**
 * Template turned into JavaScript.
 */
class Template {
  readonly source: string

  readonly filename: string

  /**
   * Statements that add to the variable `__out`.
   */
  readonly #code: string

  /**
   * Every name in the code, whether or not it is a variable.
   */
  readonly #names: ReadonlySet<string>

  /**
   * Functions by the variables they create from the data. Creating variables for exactly the
   * names that exist is much faster than `with`, and still makes a misspelled name throw.
   */
  readonly #variants = new Map<string, Compiled>()

  constructor(source: string, filename: string) {
    this.source = source
    this.filename = filename
    const { output, code } = translate(source, filename)
    this.#code = output
    this.#names = new Set(code.match(/[\p{ID_Start}$_][\p{ID_Continue}$]*/gu))
  }

  render(locals: object, include: Include, page: Page): string {
    let variables = ''
    for (const key of Object.keys(locals)) {
      if (this.#names.has(key) && !RESERVED.has(key)) variables += `,${key}=locals.${key}`
    }

    let run = this.#variants.get(variables)
    if (!run) {
      if (this.#variants.size >= MAX_VARIANTS) this.#variants.clear()
      run = this.#compile(variables)
      this.#variants.set(variables, run)
    }
    return run(locals, escapeHtml, text, include, page)
  }

  #compile(variables: string): Compiled {
    // All on the first line, so line numbers in errors are those of the template.
    let start = `'use strict';var __out=''${variables};`
    if (this.#names.has('include')) {
      start += 'const include=(name,data)=>__include(name,data,locals);'
    }
    if (this.#names.has('layout')) {
      start += 'const layout=(name,data)=>{__page.layout=name;__page.data=data};'
    }

    try {
      // The block lets the template declare variables with the same names as the data.
      return compileFunction(
        `${start}{${this.#code}\n}return __out`,
        ['locals', '__escape', '__text', '__include', '__page'],
        { filename: this.filename },
      ) as Compiled
    } catch (error) {
      if (error instanceof SyntaxError) {
        const position = error.stack?.split('\n', 1)[0] ?? this.filename
        error.message += ` (${position})`
      }
      throw error
    }
  }
}

/**
 * Turn a template into statements, with every part on the same line as in the template. Also
 * returns only the code in the tags.
 */
function translate(source: string, filename: string): { output: string; code: string } {
  let output = ''
  let code = ''
  let position = 0
  // Line breaks that had to be added, and are taken from the next text to get back in line.
  let extraLines = 0

  const addText = (value: string, lines = countLines(value)) => {
    if (value !== '') output += `;__out+=${JSON.stringify(value)};`
    const taken = Math.min(lines, extraLines)
    extraLines -= taken
    output += '\n'.repeat(lines - taken)
  }

  while (position < source.length) {
    const start = source.indexOf('<%', position)
    if (start === -1) break

    let before = source.slice(position, start)
    const type = source[start + 2] ?? ''
    if (type === '_') before = before.replace(/[ \t]+$/, '')
    addText(before.replaceAll('%%>', '%>'))

    if (type === '%') {
      addText('<%')
      position = start + 3
      continue
    }

    const end = source.indexOf('%>', start + 2)
    if (end === -1) {
      const line = countLines(source.slice(0, start)) + 1
      throw new SyntaxError(`Tag is not closed (${filename}:${line})`)
    }

    let content = source.slice(start + ('=-_#'.includes(type) && type ? 3 : 2), end)
    position = end + 2
    const last = content.at(-1)
    if (last === '-' || last === '_') {
      content = content.slice(0, -1)
      const pattern = last === '-' ? /\r?\n/y : /[ \t]*(?:\r?\n)?/y
      pattern.lastIndex = position
      position += pattern.exec(source)?.[0].length ?? 0
    }
    const skipped = countLines(source.slice(end, position))

    if (type === '#') {
      addText('', countLines(content) + skipped)
      continue
    }

    code += `${content}\n`
    // A comment would otherwise hide what comes after the tag.
    const hasComment = content.slice(content.lastIndexOf('\n') + 1).includes('//')
    const close = hasComment ? '\n' : ''
    if (hasComment) extraLines++
    if (type === '=' || type === '-') {
      const expression = content.replace(/;\s*$/, '')
      output += `;__out+=${type === '=' ? '__escape' : '__text'}((${expression}${close}));`
    } else {
      // The code may continue in the next tag, such as with `else`, or be a statement without a
      // semicolon. Only a line break works for both. Other parts start with a semicolon instead.
      const continues = /^<%(?![=\-#%])/.test(source.slice(position, position + 3))
      if (continues && !hasComment) extraLines++
      output += content + (continues ? '\n' : close || ' ')
    }
    addText('', skipped)
  }

  addText(source.slice(position).replaceAll('%%>', '%>'))
  return { output, code }
}

function countLines(value: string): number {
  return value.split('\n').length - 1
}

/**
 * Convert a value to text. Null and undefined become empty.
 */
function text(value: unknown): string {
  if (typeof value === 'string') return value
  return value === null || value === undefined ? '' : String(value)
}

/**
 * Convert a value to text that is safe in HTML, also in quoted attributes.
 */
function escapeHtml(value: unknown): string {
  const input = text(value)
  let index = input.search(/[&<>"']/)
  if (index === -1) return input

  let result = ''
  let start = 0
  for (; index < input.length; index++) {
    let entity: string
    switch (input.charCodeAt(index)) {
      case 38:
        entity = '&amp;'
        break
      case 60:
        entity = '&lt;'
        break
      case 62:
        entity = '&gt;'
        break
      case 34:
        entity = '&#34;'
        break
      case 39:
        entity = '&#39;'
        break
      default:
        continue
    }
    result += input.slice(start, index) + entity
    start = index + 1
  }
  return result + input.slice(start)
}

/**
 * Get the name of a template from the start of `paths`, given one that may be relative to the
 * template `from`.
 *
 * @throws {Error} When the name leads out of the directory.
 */
function normalize(name: string, from?: string): string {
  const relative = from !== undefined && /^\.\.?\//.test(name)
  const normalized = posix.normalize(relative ? posix.join(posix.dirname(from), name) : name)
  if (/^\.\.?(?:\/|$)|^\/|[\\\0]/.test(normalized)) {
    throw new Error(`Invalid template name ${JSON.stringify(name)}`)
  }
  return normalized
}

/**
 * Read a file, or return undefined if it doesn't exist.
 */
function read(path: string): string | undefined {
  try {
    return readFileSync(path, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  }
}
