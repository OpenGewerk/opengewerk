import { describe, expect, it } from 'vitest'

import { inPartsByTime, partsOf } from './test-parts.js'
import { partFrom, problemsOf, unevenOf } from './test-parts-check.js'

const seconds = { files: { 'src/slow.test.ts': 90, 'src/slower.test.ts': 100 }, otherwise: 30 }
const files = [
  'src/a.test.ts',
  'src/slow.test.ts',
  'src/b.test.ts',
  'src/c.test.ts',
  'src/slower.test.ts',
]

/** What Vitest hands over of a file: by where it is. */
const specification = (/** @type {string} */ file) => ({
  moduleId: `/repository/packages/server/${file}`,
})

const shardOf = async (/** @type {{ index: number, count: number } | undefined} */ shard) => {
  const Sequencer = inPartsByTime(seconds)
  // @ts-expect-error Only what the sequencer reads of Vitest.
  const sequencer = new Sequencer({ config: { root: '/repository/packages/server', shard } })

  // @ts-expect-error And of a file.
  return (await sequencer.shard(files.map(specification))).map((one) => one.moduleId)
}

describe('the tests of a package in parts', () => {
  it('take about as long, the longest file first', () => {
    expect(partsOf(files, 2, seconds)).toEqual([
      ['src/slower.test.ts', 'src/b.test.ts'],
      ['src/slow.test.ts', 'src/a.test.ts', 'src/c.test.ts'],
    ])
  })

  it('are the same in whatever order the files come', () => {
    expect(partsOf([...files].reverse(), 2, seconds)).toEqual(partsOf(files, 2, seconds))
  })

  it.each([1, 2, 3, 4, 9])('hold every file once, in %i of them', (count) => {
    const parts = partsOf(files, count, seconds)

    expect(parts).toHaveLength(count)
    expect(parts.flat().sort()).toEqual([...files].sort())
  })

  it('are what Vitest runs with a shard, every file in one of them', async () => {
    const [first, second] = [
      await shardOf({ index: 1, count: 2 }),
      await shardOf({ index: 2, count: 2 }),
    ]

    expect(first).toEqual(
      ['src/slower.test.ts', 'src/b.test.ts'].map((file) => specification(file).moduleId),
    )
    expect([...first, ...second].sort()).toEqual(
      files.map((file) => specification(file).moduleId).sort(),
    )
  })

  it('are none without a shard', async () => {
    expect(await shardOf(undefined)).toHaveLength(files.length)
  })
})

describe('the check of the parts', () => {
  const root = '/home/runner/work/repository'
  const part = (/** @type {string} */ name, /** @type {string[]} */ ran, minutes = 5) => ({
    name,
    minutes,
    files: ran.map((file) => `${root}/${file}`),
  })
  const [one, two] = ['packages/server/src/a.test.ts', 'packages/server/src/b.test.ts']

  it('finds nothing where every file ran once', () => {
    expect(problemsOf([part('server-1', [one]), part('server-2', [two])], [one, two])).toEqual([])
  })

  it('names a file no part ran, as with a part missing in the workflow', () => {
    expect(problemsOf([part('server-1', [one])], [one, two])).toEqual([
      `${two} lief in keinem Teil.`,
    ])
    expect(problemsOf([], [one])).toEqual([`${one} lief in keinem Teil.`])
  })

  it('names a file that ran twice, in two parts or in one', () => {
    expect(problemsOf([part('server-1', [one]), part('server-2', [one])], [one])).toEqual([
      `${one} lief mehrmals: server-1, server-2.`,
    ])
    expect(problemsOf([part('server-1', [one, one])], [one])).toEqual([
      `${one} lief mehrmals: server-1, server-1.`,
    ])
  })

  it('takes no file for another that ends alike', () => {
    expect(
      problemsOf([part('web', ['packages/web/other-src/a.test.ts'])], ['src/a.test.ts']),
    ).toEqual(['src/a.test.ts lief in keinem Teil.'])
    expect(
      problemsOf([part('foundation', ['packages/platform/server/src/a.test.ts'])], [one]),
    ).toEqual([`${one} lief in keinem Teil.`])
  })

  it('reads the files and the time out of a report, also from Windows', () => {
    const report = {
      startTime: 0,
      testResults: [
        { name: 'D:\\work\\packages\\server\\src\\a.test.ts', endTime: 60_000 },
        { name: `${root}/${two}`, endTime: 150_000 },
      ],
    }

    expect(partFrom('server-1', report)).toEqual({
      name: 'server-1',
      minutes: 2.5,
      files: [`D:/work/${one}`, `${root}/${two}`],
    })
    expect(partFrom('server-1', { startTime: 5, testResults: [] })).toMatchObject({ minutes: 0 })
  })

  it('says where the parts of a package take very differently long, and only there', () => {
    expect(
      unevenOf([
        part('server-1', [], 13),
        part('server-2', [], 6),
        part('platform-server-1', [], 7),
        part('platform-server-2', [], 6),
        part('rest', [], 1),
      ]),
    ).toEqual(['server'])
  })
})
