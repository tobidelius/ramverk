import { execFile, spawn } from 'node:child_process'
import { once } from 'node:events'
import { cp, mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'

const ROOT = resolve(import.meta.dirname, '../..')

/**
 * Directory with an app and the built package installed, the way a user has it.
 */
export interface Installation {
  directory: string
  uploads: string
  temporary: string
  remove(): Promise<void>
}

/**
 * Running app.
 */
export interface AppProcess {
  origin: string

  /**
   * Everything written to stdout and stderr so far.
   */
  output(): string

  /**
   * Ask the app to stop, and get its exit code.
   */
  stop(): Promise<number | null>
}

/**
 * Build the package and install it next to a copy of the app in `test/integration/app`.
 */
export async function install(): Promise<Installation> {
  const directory = await mkdtemp(join(tmpdir(), 'ramverk-integration-'))
  const uploads = join(directory, 'uploads')
  const temporary = join(directory, 'tmp')
  const target = join(directory, 'node_modules/ramverk')
  await Promise.all([uploads, temporary, target].map((path) => mkdir(path, { recursive: true })))

  const tsc = join(ROOT, 'node_modules/.bin/tsc')
  const build = ['-p', join(ROOT, 'tsconfig.build.json'), '--outDir', join(target, 'dist')]
  await promisify(execFile)(tsc, build)
  await cp(join(ROOT, 'package.json'), join(target, 'package.json'))
  await cp(join(ROOT, 'test/integration/app'), directory, { recursive: true })

  return {
    directory,
    uploads,
    temporary,
    remove: () => rm(directory, { recursive: true, force: true }),
  }
}

/**
 * Start the app in production mode, and wait until it listens.
 *
 * Rejects with the output of the app if it exits before that.
 */
export async function start(
  { directory, uploads, temporary }: Installation,
  env: Record<string, string> = {},
): Promise<AppProcess> {
  const child = spawn(process.execPath, ['server.ts'], {
    cwd: directory,
    env: {
      PATH: process.env.PATH,
      NODE_ENV: 'production',
      COOKIE_SECRET: 's'.repeat(32),
      UPLOADS: uploads,
      TMPDIR: temporary,
      ...env,
    },
  })
  const exited = once(child, 'close') as Promise<[number | null]>

  let output = ''
  const origin = await new Promise<string>((resolve, reject) => {
    const read = (data: Buffer) => {
      output += data
      const match = /listening on (\S+)\n/.exec(output)
      if (match?.[1]) resolve(match[1])
    }
    child.stdout.on('data', read)
    child.stderr.on('data', read)
    exited.then(([code]) => reject(new Error(`Exited with ${code}: ${output}`)), reject)
  })

  return {
    origin,
    output: () => output,
    async stop() {
      child.kill('SIGTERM')
      const [code] = await exited
      return code
    },
  }
}
