import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { auditReasonsIn } from './reason-gaps.js'

let source: string

beforeAll(() => {
  source = mkdtempSync(join(tmpdir(), 'audit-reasons-'))
})

afterAll(() => {
  rmSync(source, { recursive: true })
})

/** What is found in some files, each in a folder of its own for the test. */
function found(files: Readonly<Record<string, string>>): string[] {
  const folder = mkdtempSync(join(source, 'case-'))

  mkdirSync(folder, { recursive: true })

  for (const [name, text] of Object.entries(files)) {
    writeFileSync(join(folder, name), text, 'utf8')
  }

  return auditReasonsIn([folder])
}

describe('the reasons the code hands to a transaction', () => {
  it.each(["'cleanup'", '"cleanup"', '`cleanup`'])('are found in the quotes of %s', (text) => {
    expect(found({ 'a.ts': `run({ tenantId, reason: ${text} })` })).toEqual(['cleanup'])
    expect(found({ 'a.ts': `const why = ${text}\nrun({ tenantId, reason: why })` })).toEqual([
      'cleanup',
    ])
  })

  it.each(["row['kind'] === last", "mode === 'manual'", "'manual' !== mode"])(
    'are both of two, and nothing of what %s asks',
    (asked) => {
      expect(found({ 'a.ts': `run({ tenantId, reason: ${asked} ? 'first' : 'second' })` })).toEqual(
        ['first', 'second'],
      )
    },
  )

  it.each(["mode === 'manual' ? why : last", 'why ?? last', "mode ? why : 'second'"])(
    'are what the names in %s stand for',
    (reason) => {
      expect(
        found({
          'a.ts': `const mode = 'mode'\nconst why = 'first'\nconst last = 'second'\nrun({ tenantId, reason: ${reason} })`,
        }),
      ).toEqual(['first', 'second'])
    },
  )

  it.each([
    "const reason = setUp ? 'first' : 'second'",
    "const reason: string = mode === 'manual' ? 'first' : 'second'",
    "const reason =\n  mode === 'manual' && setUp\n    ? 'first'\n    : 'second'",
    "const last = 'second'\nconst reason = setUp ? 'first' : last",
    "const reason = why ?? 'second'\nconst why = mode ? 'first' : reason",
  ])('are both of a constant that is chosen by a condition: %s', (written) => {
    expect(found({ 'a.ts': `${written}\nrun({ tenantId, reason })` })).toEqual(['first', 'second'])
  })

  it('are not what a constant calls or holds', () => {
    expect(
      found({
        'a.ts':
          "const why = wordOf('first')\nconst last = row['second']\nrun({ tenantId, reason: why ?? last })",
      }),
    ).toEqual([])
  })

  it('leave out a text a value is set into', () => {
    expect(found({ 'a.ts': 'run({ tenantId, reason: `of ${name}` })' })).toEqual([])
  })

  it('come from the constant of the file, and not from one of the same name elsewhere', () => {
    expect(
      found({
        'a.ts': "const reason = 'cleanup'\nrun({ tenantId, reason })",
        'b.ts': "export const reason = 'diagnostic'",
      }),
    ).toEqual(['cleanup'])
  })

  it('come from the constant that is imported, of the file it is imported from', () => {
    const others = {
      'b.ts': "export const why = 'cleanup'",
      'c.ts': "export const why = 'diagnostic'",
    }

    expect(
      found({ ...others, 'a.ts': "import { why } from './b.js'\nrun({ tenantId, reason: why })" }),
    ).toEqual(['cleanup'])
    expect(
      found({
        ...others,
        'a.ts': "import { other, why as reason } from './b.js'\nrun({ tenantId, reason })",
      }),
    ).toEqual(['cleanup'])
  })

  it('come from a constant that is exported further down, beside what the file hands out itself', () => {
    expect(
      found({
        'a.ts': "import run, { why } from './b.js'\nrun({ tenantId, reason: why })",
        'b.ts': "const why = 'cleanup'\nexport default run\nexport { why }",
        'c.ts': "export const why = 'diagnostic'",
      }),
    ).toEqual(['cleanup'])
  })

  it('come from every constant of the name where the import does not say the file', () => {
    expect(
      found({
        'a.ts': "import { why } from './index.js'\nrun({ tenantId, reason: why })",
        'b.ts': "export const why = 'cleanup'",
        'c.ts': "export const why = 'diagnostic'",
        'index.ts': "export * from './b.js'",
      }),
    ).toEqual(['cleanup', 'diagnostic'])
  })
})
