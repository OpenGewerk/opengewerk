import type { FormDefinition, FormValues, GroupBlock } from '@opengewerk/domain'
import { describe, expect, it } from 'vitest'

import { mergedAnswers } from './merged-answers.js'

const form = {
  key: 'probe',
  version: 1,
  title: 'Probe',
  attachesTo: 'installation',
  sections: [
    {
      key: 'all',
      title: 'Alles',
      fields: [
        { kind: 'text', key: 'tester', label: 'Prüfer' },
        { kind: 'text', key: 'instrument', label: 'Messgerät' },
        {
          kind: 'group',
          key: 'circuits',
          label: 'Stromkreise',
          fields: [
            { kind: 'text', key: 'remark', label: 'Bemerkung' },
            { kind: 'yes_no', key: 'button', label: 'Prüftaste' },
          ],
        },
      ],
    },
  ],
} as unknown as FormDefinition

const block = (
  circuitId: string | null,
  values: GroupBlock['values'] = {},
  designation = circuitId,
) => ({ circuitId, circuit: circuitId === null ? null : { designation }, values }) as GroupBlock

/** What comes out, and what was changed on both sides. */
function merged(before: FormValues, mine: FormValues, theirs: FormValues) {
  const { values, clashes } = mergedAnswers(form, mine, before, theirs)

  return {
    values,
    clashes: clashes.map((each) => [
      each.block?.circuitId ?? null,
      each.field?.label ?? null,
      each.key,
      each.theirs,
    ]),
  }
}

describe('the answers of a protocol changed on two sides (#1366)', () => {
  const before = { tester: 'Paul', instrument: 'Benning' }

  it('stand together where each side changed another one', () => {
    expect(
      merged(before, { ...before, tester: 'Jonas' }, { ...before, instrument: 'Fluke' }),
    ).toEqual({ values: { tester: 'Jonas', instrument: 'Fluke' }, clashes: [] })
    // Entered, and taken out.
    expect(merged({ tester: 'Paul' }, {}, { tester: 'Paul', instrument: 'Fluke' })).toEqual({
      values: { instrument: 'Fluke' },
      clashes: [],
    })
    expect(merged({ tester: 'Paul' }, { tester: 'Paul', instrument: 'Fluke' }, {})).toEqual({
      values: { instrument: 'Fluke' },
      clashes: [],
    })
  })

  it('are the same in whatever order their keys came to stand', () => {
    // Emptied and typed anew, a key stands at the end.
    const typedAnew = block(null, { button: true, remark: 'Dose' })
    const stood = block(null, { remark: 'Dose', button: true })
    const theirs = { circuits: [stood, block(null, { remark: 'Neu' })] }

    expect(merged({ circuits: [stood] }, { circuits: [typedAnew] }, theirs)).toEqual({
      values: theirs,
      clashes: [],
    })
    // Gone there with its circuit, and nothing entered in it here.
    expect(
      merged(
        { circuits: [{ ...stood, circuitId: 'F1' } as GroupBlock] },
        { circuits: [{ ...typedAnew, circuitId: 'F1' } as GroupBlock] },
        { circuits: [] },
      ).values,
    ).toEqual({ circuits: [] })
  })

  it('are the text the record holds where nothing was changed here', () => {
    const theirs = { instrument: 'Fluke', tester: 'Paul' }

    expect(JSON.stringify(merged(before, before, theirs).values)).toBe(JSON.stringify(theirs))
    expect(
      JSON.stringify(merged(before, { tester: 'Paul', instrument: 'Fluke' }, theirs).values),
    ).toBe(JSON.stringify(theirs))
  })

  it('name the one both changed, where that is not the same on both sides', () => {
    const theirs = { ...before, tester: 'Sabine' }

    expect(merged(before, { ...before, tester: 'Jonas' }, theirs)).toEqual({
      values: { ...before, tester: 'Jonas' },
      clashes: [[null, 'Prüfer', 'tester', 'Sabine']],
    })
    expect(merged(before, theirs, theirs)).toEqual({ values: theirs, clashes: [] })
    // Taken out on one side, and put another way on the other.
    expect(merged(before, { instrument: 'Benning' }, theirs)).toEqual({
      values: { instrument: 'Benning' },
      clashes: [[null, 'Prüfer', 'tester', 'Sabine']],
    })
    // One the form does not know, from another version of it.
    expect(merged({}, { other: 'a' }, { other: 'b' })).toEqual({
      values: { other: 'a' },
      clashes: [[null, null, 'other', 'b']],
    })
  })

  it('stand together within the block of a circuit as well', () => {
    expect(
      merged(
        { circuits: [block('k-1'), block('k-2', { remark: 'alt' })] },
        { circuits: [block('k-1', { remark: 'feucht' }), block('k-2', { remark: 'hier' })] },
        {
          circuits: [
            block('k-1', { button: true }),
            block('k-2', { remark: 'dort', button: false }),
          ],
        },
      ),
    ).toEqual({
      values: {
        circuits: [
          block('k-1', { button: true, remark: 'feucht' }),
          block('k-2', { remark: 'hier', button: false }),
        ],
      },
      clashes: [['k-2', 'Bemerkung', 'remark', 'dort']],
    })
  })

  it('name the group of a block, which another group may have for the same circuit', () => {
    const [section] = form.sections
    const second = {
      ...form,
      sections: [
        section,
        {
          key: 'again',
          title: 'Noch einmal',
          fields: section?.fields
            .filter(({ kind }) => kind === 'group')
            .map((field) => ({ ...field, key: 'repeated' })),
        },
      ],
    } as FormDefinition
    const answers = (remark: string) => ({
      circuits: [block('k-1', { remark })],
      repeated: [block('k-1', { remark })],
      tester: remark,
    })

    expect(
      mergedAnswers(second, answers('hier'), answers('alt'), answers('dort')).clashes.map(
        (each) => [each.key, each.group],
      ),
    ).toEqual([
      ['remark', 'circuits'],
      ['remark', 'repeated'],
      ['tester', null],
    ])
  })

  it('leave what both changed as it is over there, where only the rest is wanted', () => {
    const { values, clashes } = mergedAnswers(
      form,
      { ...before, tester: 'Jonas', circuits: [block('k-1', { remark: 'hier', button: true })] },
      { ...before, circuits: [block('k-1')] },
      { instrument: 'Fluke', tester: 'Sabine', circuits: [block('k-1', { remark: 'dort' })] },
      'theirs',
    )

    expect(values).toEqual({
      instrument: 'Fluke',
      tester: 'Sabine',
      circuits: [block('k-1', { remark: 'dort', button: true })],
    })
    expect(clashes.map((each) => each.key)).toEqual(['tester', 'remark'])
  })

  it('leave what both changed as it was before, and the rest as it is by now (#1367)', () => {
    expect(
      mergedAnswers(
        form,
        {
          ...before,
          tester: 'Jonas',
          circuits: [
            block('k-1', { remark: 'hier', button: true }),
            block('k-2', { remark: 'neu hier' }),
          ],
        },
        { ...before, circuits: [block('k-1', { remark: 'vorher' })] },
        {
          instrument: 'Fluke',
          tester: 'Sabine',
          circuits: [block('k-1', { remark: 'dort' }), block('k-2', { remark: 'neu dort' })],
        },
        'before',
      ).values,
    ).toEqual({
      instrument: 'Fluke',
      tester: before.tester,
      circuits: [block('k-1', { remark: 'vorher', button: true }), block('k-2')],
    })
  })

  it('keep a circuit taken over on one side, and one that went only with what was entered since', () => {
    const [first, second] = [block('k-1', { remark: 'eins' }), block('k-2', { remark: 'zwei' })]

    // Another one here, another one there.
    expect(
      merged(
        { circuits: [first] },
        { circuits: [first, block('k-3')] },
        { circuits: [first, block('k-4')] },
      ).values,
    ).toEqual({ circuits: [first, block('k-4'), block('k-3')] })
    // Gone there, and only something else changed here.
    expect(
      merged(
        { circuits: [first, second] },
        { circuits: [block('k-1', { remark: 'neu' }), second] },
        { circuits: [first] },
      ).values,
    ).toEqual({ circuits: [block('k-1', { remark: 'neu' })] })
    // Gone here, and only something else changed there.
    expect(
      merged(
        { circuits: [first, second] },
        { circuits: [first] },
        { circuits: [block('k-1', { remark: 'neu' }), second] },
      ).values,
    ).toEqual({ circuits: [block('k-1', { remark: 'neu' })] })
    // Gone there, and measured here since.
    expect(
      merged(
        { circuits: [first, second] },
        { circuits: [first, block('k-2', { remark: 'gemessen' })] },
        { circuits: [block('k-1', { remark: 'neu' })] },
      ).values,
    ).toEqual({
      circuits: [block('k-1', { remark: 'neu' }), block('k-2', { remark: 'gemessen' })],
    })
  })

  it('keep a circuit one side took over anew while it went on the other', () => {
    const [first, old, renamed] = [block('k-1'), block('k-2', {}, 'F2'), block('k-2', {}, 'F2 neu')]
    const all = { circuits: [first, old] }
    const taken = { circuits: [first, renamed] }
    const gone = { circuits: [first] }

    expect(merged(all, taken, gone).values).toEqual(taken)
    expect(merged(all, gone, taken).values).toEqual(taken)
    // And where nobody touched it, it goes.
    expect(merged(all, { ...all, tester: 'Jonas' }, gone).values).toEqual({
      ...gone,
      tester: 'Jonas',
    })
  })

  it('take what hangs on a circuit from the side that took it over anew', () => {
    const [old, renamed] = [block('k-1', {}, 'F1'), block('k-1', {}, 'F1 neu')]
    const changed = { remark: 'x' }

    for (const [mine, theirs] of [
      [renamed, { ...old, values: changed }],
      [{ ...old, values: changed }, renamed],
    ] as const) {
      expect(
        merged({ circuits: [old] }, { circuits: [mine] }, { circuits: [theirs] }).values,
      ).toEqual({ circuits: [{ ...renamed, values: changed }] })
    }
  })

  it.each([
    ['mine', 'F1 hier'],
    ['theirs', 'F1 dort'],
    ['before', 'F1'],
  ] as const)(
    'name the circuit both sides took over anew, and leave %s where that is wanted',
    (standing, stands) => {
      const { values, clashes } = mergedAnswers(
        form,
        { circuits: [block('k-1', { remark: 'hier' }, 'F1 hier')] },
        { circuits: [block('k-1', {}, 'F1')] },
        { circuits: [block('k-1', { button: true }, 'F1 dort')] },
        standing,
      )

      expect(values).toEqual({
        circuits: [block('k-1', { button: true, remark: 'hier' }, stands)],
      })
      expect(
        clashes.map((each) => [each.group, each.key, each.field?.kind, each.block, each.theirs]),
      ).toEqual([
        [
          'circuits',
          'circuit',
          'group',
          block('k-1', { button: true }, 'F1 dort'),
          [block('k-1', {}, 'F1 dort')],
        ],
      ])
    },
  )

  it('name a circuit added on both sides, each from another chart, and none from the same', () => {
    const added = (mine: string, theirs: string) =>
      mergedAnswers(
        form,
        { circuits: [block('k-1', {}, mine)] },
        { circuits: [] },
        { circuits: [block('k-1', {}, theirs)] },
        'before',
      )

    expect(added('F1 hier', 'F1 dort').clashes).toHaveLength(1)
    // As seen before there was none, so that saving over it becomes a conflict.
    expect(added('F1 hier', 'F1 dort').values).toEqual({
      circuits: [{ ...block('k-1'), circuit: null }],
    })
    expect(added('F1', 'F1')).toEqual({
      clashes: [],
      values: { circuits: [block('k-1', {}, 'F1')] },
    })
  })

  it('count free blocks as one answer, for nothing tells one from the other', () => {
    const theirs = [block(null, { remark: 'dort' }), block(null)]

    expect(
      merged(
        { circuits: [block(null)] },
        { circuits: [block(null, { remark: 'hier' })] },
        { circuits: theirs },
      ),
    ).toEqual({
      values: { circuits: [block(null, { remark: 'hier' })] },
      clashes: [[null, 'Stromkreise', 'circuits', theirs]],
    })

    // Nor where the circuit is not named at all, which the server takes as well.
    const nameless = (remark: string) => ({ values: { remark } }) as unknown as GroupBlock
    const both = [nameless('dort'), nameless('daneben')]

    expect(
      merged({ circuits: [nameless('')] }, { circuits: [nameless('hier')] }, { circuits: both }),
    ).toEqual({
      values: { circuits: [nameless('hier')] },
      clashes: [[null, 'Stromkreise', 'circuits', both]],
    })
  })
})
