import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { foundationAuditReasons } from '@opengewerk/platform-domain'
import { probeAuditVocabulary } from '@opengewerk/platform-domain/testing'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { auditReasonGaps, auditReasonsIn } from './reason-gaps.js'

let source: string

beforeAll(() => {
  source = mkdtempSync(join(tmpdir(), 'audit-reasons-'))
})

afterAll(() => {
  rmSync(source, { recursive: true })
})

/** A folder of its own for the test, with some files. */
function written(files: Readonly<Record<string, string>>): string {
  const folder = mkdtempSync(join(source, 'case-'))

  mkdirSync(folder, { recursive: true })

  for (const [name, text] of Object.entries(files)) {
    writeFileSync(join(folder, name), text, 'utf8')
  }

  return folder
}

const found = (files: Readonly<Record<string, string>>) => auditReasonsIn([written(files)])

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

  it.each([
    "{ tenantId, reason: 'first', ...(actor === undefined ? {} : { userId: actor }) }",
    "{ ...(actor === undefined ? {} : { userId: actor }), tenantId, reason: 'first' }",
    "{\n  tenantId,\n  on: { day: { of: [1, 2] } },\n  reason: 'first',\n}",
  ])('are found beside parts with braces of their own, as in %s', (actor) => {
    expect(found({ 'a.ts': `function pass() {\n  run(${actor}, () => {})\n}` })).toEqual(['first'])
  })

  it.each([
    "{ ...scan, state: 'failed', reason: 'first' }",
    "{ tenantId, reason: words[kind ?? 'first'].reason }",
  ])('are none in %s', (actor) => {
    expect(found({ 'a.ts': `run(${actor})` })).toEqual([])
  })

  it.each([
    "{ [first]: 'first.way', '/second': 'second.way', third: other }",
    "{\n  [first]: 'first.way',\n  '/second': 'second.way',\n  third: other,\n}",
    "['first.way', 'second.way', other]",
  ])('are all a table holds that one is looked up in, as %s', (table) => {
    const set = `const first = '/first'\nconst other = 'third.way'\nconst ways: Readonly<Record<string, string>> = ${table}\n`
    const all = ['first.way', 'second.way', 'third.way']

    expect(
      found({
        'a.ts': `${set}const reason = ways[path ?? 'none.at-all']\nrun({ tenantId, reason })`,
      }),
    ).toEqual(all)
    expect(found({ 'a.ts': `${set}run({ tenantId, reason: ways[path] ?? 'last' })` })).toEqual([
      'first.way',
      'last',
      'second.way',
      'third.way',
    ])
    expect(
      found({
        'a.ts': `import { ways } from './b.js'\nrun({ tenantId, reason: ways[path] })`,
        'b.ts': `${set}export { ways }`,
      }),
    ).toEqual(all)
  })

  it.each(['ways[path]!', 'ways[path] as string', 'ways?.[path]', 'ways.first', 'ways?.first'])(
    'are all a table holds, as it is asked by %s',
    (asked) => {
      expect(
        found({
          'a.ts': `const ways = { first: 'first.way' as const, second: 'second.way' }\nrun({ tenantId, reason: ${asked} })`,
        }),
      ).toEqual(['first.way', 'second.way'])
    },
  )

  it.each([
    "sql`select set_config('app.reason', ${first}, true)`",
    "sql`select set_config(\n  'app.reason',\n  ${first},\n  true)`",
    "\"select set_config('app.reason', 'first.way', true)\"",
  ])('are found in a statement that sets one, as %s', (statement) => {
    expect(found({ 'a.ts': `const first = 'first.way'\nawait tx.execute(${statement})` })).toEqual([
      'first.way',
    ])
  })

  it.each([
    "sql`select set_config('app.tenant_id', ${first}, true)`",
    '"select set_config(\'app.reason\', $1, true)"',
    "sql`select set_config('app.reason', ${rows[0]?.reason ?? ''}, true)`",
  ])('are none in %s', (statement) => {
    expect(found({ 'a.ts': `const first = 'first.way'\nawait tx.execute(${statement})` })).toEqual(
      [],
    )
  })

  it('are found through a function with types of any depth', () => {
    const taking =
      'function record<T extends { data: { id: string } }>(reason: string) {\n  run({ tenantId, reason }, work)\n}\n'

    expect(found({ 'a.ts': `${taking}record('first.way')` })).toEqual(['first.way'])
  })

  it('are none where a block or a list only holds the word', () => {
    expect(
      found({
        'a.ts': `function pass(tenantId) {\n  const reason = 'first'\n  log(tenantId, reason, {})\n}`,
      }),
    ).toEqual([])
  })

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
    "const reason =\n  mode &&\n  asked\n    ? 'first'\n    : 'second'",
    "const reason = mode ?\n  'first' :\n  'second'",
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

  it.each([
    "database.forInstance(work, undefined, 'first.way')",
    "database.forInstance((tx) => remove(tx, [id], { a, b }), user ?? '', 'first.way')",
    "database.forInstance<void>(async () => {}, undefined, 'first.way')",
    "database.forInstance<Map<string, (at: Date) => Id[]>>(work, undefined, 'first.way')",
    "database.forInstance<{ a: string; b: number }>(work, undefined, 'first.way')",
    "if (a<b && c) { database.forInstance<A<B<C<{ d: E<F>; g: () => H }>>>>(work, undefined, 'first.way') }",
    "database?.forInstance?.(work, undefined, 'first.way')",
    "database.forInstance(keep(new Map<string, number>()), undefined, 'first.way')",
    "const database = { forInstance: async <Kept,>(reason: string) => {} }\ndatabase.forInstance('first.way')",
    "const why = asked ? 'first.way' : 'second.way'\nawait database.forInstance(work, '', why)",
    "note(tx, { reason: 'first.way', actor })",
    "const ways = { reset: { reason: 'first.way', write: (tx) => insert(tx) } }",
  ])('are found on the way to a transaction: %s', (written) => {
    const taker =
      "class Database {\n  async forInstance<Result>(\n    work: (tx: Map<string, Id>, at: Date) => Result,\n    userId?: Pick<Person, 'kept' | 'id'>,\n    reason = 'plain',\n  ): Promise<Result> {}\n}"

    expect(found({ 'a.ts': written, 'b.ts': taker })).toEqual([
      'first.way',
      'plain',
      ...(written.includes('second') ? ['second.way'] : []),
    ])
  })

  it.each([
    "hold(tx, 'Reklamation an der Wallbox', 'first.way')",
    "hold(tx, 'record_missing')",
    "const refused = { reason: 'vanished', available: false }",
    "const refused = { outcome: 'refused', reason: 'first.way' }",
    "holdBack(tx, 'first.way')",
    "function close(tx: Transaction, { ended }: Pick<Gone<Session>, 'ended' | 'at'>, reason: string): void {}",
  ])('are none in %s', (written) => {
    const taker = 'function hold(tx: Transaction, reason: string): void {}'

    expect(found({ 'a.ts': written, 'b.ts': taker })).toEqual([])
  })

  it('are in the source of the foundation for every word it has', () => {
    const own = auditReasonsIn([fileURLToPath(new URL('..', import.meta.url))])

    // Written by a migration, and the rights of the sync.
    expect(foundationAuditReasons.filter((reason) => !own.includes(reason))).toEqual([
      'migration',
      'sync.read',
      'sync.write',
    ])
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

describe('the reasons nobody gave words', () => {
  it('are named, those of a transaction that only reads left out', () => {
    const folder = written({
      'a.ts':
        "const why = ended ? 'session.expire' : 'stale.key'\nrun({ tenantId, reason: why, ...(by ? { userId: by } : {}) })",
      'b.ts': "run({ tenantId, reason: 'calendar' })",
    })

    expect(auditReasonGaps(probeAuditVocabulary, [folder], ['calendar'])).toEqual(['stale.key'])
    expect(auditReasonGaps(probeAuditVocabulary, [folder])).toEqual(['calendar', 'stale.key'])
  })
})
