import { readdirSync, readFileSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

/**
 * A test that sends requests at once starts its server itself (#1529). Handed
 * one that does not listen, supertest opens and closes it around each request,
 * and a request sent while another one closes it is reset (ECONNRESET): now
 * and then, and mostly where many run at once.
 *
 * It finds a test by `Promise.all`, `allSettled` and `race`, and not one that
 * starts its requests one by one and awaits them later.
 */

/** Keeps its server open itself, in the tests that send a request beside another (`keepListening`). */
const opensItself = ['server/src/api/article-imports.test.ts']

const packages = fileURLToPath(new URL('../..', import.meta.url))

function testsIn(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name)

    if (entry.isDirectory()) {
      return testsIn(path)
    }

    return entry.name.endsWith('.test.ts') ? [path] : []
  })
}

const sendingAtOnce = [join('server', 'src'), join('platform', 'server', 'src')]
  .flatMap((directory) => testsIn(join(packages, directory)))
  .map((path) => ({
    path: relative(packages, path).split(sep).join('/'),
    text: readFileSync(path, 'utf8'),
  }))
  .filter(
    ({ text }) => text.includes('getHttpServer()') && /Promise\.(all|allSettled|race)\(/.test(text),
  )

describe('a test that sends requests at once', () => {
  it('has a server that listens, and not one that is only initialised', () => {
    expect(sendingAtOnce.length).toBeGreaterThan(20)
    expect(
      sendingAtOnce.filter(({ text }) => /\.init\(\)/.test(text)).map(({ path }) => path),
    ).toEqual(opensItself)
  })
})
