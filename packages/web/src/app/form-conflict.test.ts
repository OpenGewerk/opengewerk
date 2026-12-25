import {
  type FormValues,
  formValuesText,
  type GroupBlock,
  readFormValues,
  type RecordState,
  reportDefinition,
  type SyncConflict,
} from '@opengewerk/domain'
import type { SyncClient } from '@opengewerk/platform-web/sync'
import { moment } from '@opengewerk/platform-web/format'
import { describe, expect, it } from 'vitest'

import { protocolAnswers, reportAnswers } from './form-conflict.js'

/**
 * What the card of a conflict says about the answers of a form (#1367): each
 * one the version of the device would change, by the name it has there, and
 * what goes in with that version.
 */

const rows: Record<string, RecordState[]> = {
  attachments: [{ id: 'f-1', title: 'Verteiler offen' }],
  form_definitions: [
    {
      id: 'fd-1',
      key: 'report',
      definitionVersion: 1,
      definition: JSON.stringify(
        reportDefinition(1, [
          { kind: 'text', key: 'field_1', label: 'Wetter' },
          { kind: 'number', key: 'field_2', label: 'Anfahrt', unit: 'kilometre', decimals: 0 },
        ]),
      ),
    },
    {
      id: 'fd-2',
      key: 'report',
      definitionVersion: 2,
      definition: JSON.stringify(
        reportDefinition(2, [{ kind: 'text', key: 'field_1', label: 'Wetterlage' }]),
      ),
    },
  ],
}
const client = {
  get: (entity: string, id: string) => rows[entity]?.find((row) => row.id === id) ?? null,
  list: (entity: string) => rows[entity] ?? [],
} as unknown as SyncClient

const protocol = { id: 'p-1', definitionKey: 'vde-0100-600', definitionVersion: 4 }

/** What the card says of a protocol: what the device wanted, had seen, and what holds by now. */
function onCard(
  wanted: FormValues,
  seen: FormValues,
  found: FormValues,
  change: Readonly<Record<string, unknown>> = {},
  record: RecordState = protocol,
) {
  const said = protocolAnswers(
    client,
    {
      wanted: { values: formValuesText(wanted), ...change },
      seen: { values: formValuesText(seen) },
    } as unknown as SyncConflict,
    record,
    formValuesText(found),
  )

  return {
    answers: said?.answers.map((each) => [each.label, each.wanted, each.seen, each.found]),
    taken: readFormValues(said?.taken as string),
  }
}

const kitchen = (values: GroupBlock['values'], circuit: Partial<GroupBlock['circuit']> = {}) => ({
  circuitId: 'c-1',
  circuit: {
    designation: 'F1',
    consumer: 'Küche',
    tripCharacteristic: 'b',
    ratedCurrentMilli: 16_000,
    ratedResidualCurrentMilli: 30,
    ...circuit,
  } as GroupBlock['circuit'],
  values,
})
const free = (values: GroupBlock['values']): GroupBlock => ({
  circuitId: null,
  circuit: null,
  values,
})
const signature = {
  name: 'Mara Lindner',
  signedAt: '2026-10-03T12:30:00.000Z',
  path: 'M 0 0 L 1 1',
}

describe('the answers of a protocol on the card of a conflict', () => {
  it('stand there as well where one was kept as nothing, which no form writes', () => {
    const nothing = { tester: null } as unknown as FormValues

    expect(onCard({ tester: 'Mara' }, nothing, { tester: 'Nora' }).answers?.[0]?.[1]).toBe('Mara')
  })

  it.each([
    ['nothing in place of a circuit', [null]],
    ['a circuit without answers', [{ circuitId: 'c-1', circuit: null }]],
    ['one whose answers are nothing', [{ circuitId: 'c-1', circuit: null, values: null }]],
  ])('are left as they came with %s, which no form writes either', (_, circuits) => {
    const broken = { circuits } as unknown as FormValues
    const whole = { circuits: [kitchen({ loop_impedance: 780 })] }

    expect(onCard(broken, whole, whole).answers).toBeUndefined()
    // What the device wanted can still be read where only the other side cannot.
    expect(onCard(whole, broken, broken).taken).toEqual(whole)
  })

  it.each([null, 'gestern'])('name no time a signature does not have (%s)', (signedAt) => {
    const undated = { approval: { name: 'Mara', signedAt } } as unknown as FormValues

    expect(onCard(undated, {}, {}).answers).toEqual([
      ['approval', 'eingetragen', 'nicht angegeben', 'nicht angegeben'],
    ])
  })

  it('are those the version of the device changes, under the name they have in the form', () => {
    expect(
      onCard(
        { tester: 'Mara Lindner', nominal_voltage: 400_000, occasion: 'new' },
        { tester: 'Mara Lindner', nominal_voltage: 230_000 },
        { tester: 'Mara Lindner', nominal_voltage: 231_000, defects: 'Klemme lose' },
      ),
    ).toEqual({
      answers: [
        ['Anlass', 'Neuanlage', 'nicht angegeben', 'nicht angegeben'],
        ['Nennspannung', '400 V', '230 V', '231 V'],
      ],
      // What was entered elsewhere only goes along.
      taken: {
        tester: 'Mara Lindner',
        nominal_voltage: 400_000,
        occasion: 'new',
        defects: 'Klemme lose',
      },
    })
  })

  it('go in as they were signed, and say what of somebody else goes with it', () => {
    const signed = { tester: 'Mara Lindner', tester_signature: signature }

    expect(
      onCard(
        signed,
        { tester: 'Mara Lindner' },
        { tester: 'Mara Lindner', defects: 'Klemme lose' },
        { status: 'signed' },
      ),
    ).toEqual({
      answers: [
        ['Mängel', 'nicht angegeben', 'nicht angegeben', 'Klemme lose'],
        [
          'Unterschrift des Prüfers',
          `Mara Lindner, ${moment(signature.signedAt)}`,
          'nicht angegeben',
          'nicht angegeben',
        ],
      ],
      taken: signed,
    })
  })

  it('name the circuit and the measured value, and the circuit where it is another by now', () => {
    expect(
      onCard(
        { circuits: [kitchen({ insulation_resistance: 500_000, loop_impedance: 400 })] },
        { circuits: [kitchen({ insulation_resistance: 200_000 })] },
        {
          circuits: [
            kitchen(
              { insulation_resistance: 200_000, remark: 'Dose 3' },
              { ratedCurrentMilli: 10_000 },
            ),
          ],
        },
      ),
    ).toEqual({
      answers: [
        ['F1 Küche, Isolationswiderstand Riso', '500,00 MΩ', '200,00 MΩ', '200,00 MΩ'],
        ['F1 Küche, Schleifenimpedanz Zs', '0,40 Ω', 'nicht angegeben', 'nicht angegeben'],
      ],
      taken: {
        circuits: [
          kitchen(
            { insulation_resistance: 500_000, loop_impedance: 400, remark: 'Dose 3' },
            { ratedCurrentMilli: 10_000 },
          ),
        ],
      },
    })
    // Signed, the circuit stands as it was under the signature, and goes in so.
    const signed = onCard(
      { circuits: [kitchen({})] },
      { circuits: [kitchen({})] },
      { circuits: [kitchen({}, { ratedCurrentMilli: 10_000 })] },
      { status: 'signed' },
    )

    expect(signed.taken).toEqual({ circuits: [kitchen({})] })
    expect(signed.answers).toEqual([
      [
        'F1 Küche, Stromkreis',
        'F1 Küche, B 16 A, 30 mA',
        'F1 Küche, B 16 A, 30 mA',
        'F1 Küche, B 10 A, 30 mA',
      ],
    ])
  })

  it('count a whole block more or less as one answer', () => {
    expect(
      onCard(
        {
          circuits: [
            kitchen({}),
            { ...kitchen({ remark: 'neu' }, { designation: 'F2' }), circuitId: 'c-2' },
          ],
        },
        { circuits: [kitchen({})] },
        { circuits: [kitchen({})] },
      ).answers,
    ).toEqual([['F2 Küche', 'im Protokoll, 1 Angabe', 'nicht im Protokoll', 'nicht im Protokoll']])
    expect(
      onCard(
        { circuits: [] },
        { circuits: [kitchen({ remark: 'x', loop_impedance: 400 })] },
        { circuits: [kitchen({ remark: 'x', loop_impedance: 400 })] },
      ).answers,
    ).toEqual([
      ['F1 Küche', 'nicht im Protokoll', 'im Protokoll, 2 Angaben', 'im Protokoll, 2 Angaben'],
    ])
  })

  it('tell the block of a circuit by the circuit, wherever it stands', () => {
    const cellar = (values: GroupBlock['values']) => ({
      ...kitchen(values, { designation: 'F2', consumer: 'Keller' }),
      circuitId: 'c-2',
    })
    const both = { circuits: [kitchen({ remark: 'x' }), cellar({ remark: 'alt' })] }

    // The first one is gone on the device, so that the second stands in its place.
    expect(onCard({ circuits: [cellar({ remark: 'neu' })] }, both, both).answers).toEqual([
      ['F1 Küche', 'nicht im Protokoll', 'im Protokoll, 1 Angabe', 'im Protokoll, 1 Angabe'],
      ['F2 Keller, Bemerkung', 'neu', 'alt', 'alt'],
    ])
  })

  it('tell free blocks by their place', () => {
    expect(
      onCard(
        { circuits: [free({ remark: 'eins' }), free({ remark: 'zwei neu' })] },
        { circuits: [free({ remark: 'eins' }), free({ remark: 'zwei' })] },
        { circuits: [free({ remark: 'eins' }), free({ remark: 'zwei' })] },
      ).answers,
    ).toEqual([['Block 2, Bemerkung', 'zwei neu', 'zwei', 'zwei']])

    // Also one that does not name its circuit at all, which the server takes as well.
    const nameless = (remark: string) => ({ values: { remark } }) as unknown as GroupBlock

    expect(
      onCard(
        { circuits: [nameless('eins'), nameless('zwei neu')] },
        { circuits: [nameless('eins'), nameless('zwei')] },
        { circuits: [nameless('eins'), nameless('zwei')] },
      ).answers,
    ).toEqual([['Block 2, Bemerkung', 'zwei neu', 'zwei', 'zwei']])
  })

  it('show a picture by its name, where the device knows it', () => {
    expect(onCard({ photo: 'f-1' }, {}, { photo: 'f-2' }).answers).toEqual([
      ['Foto', 'Verteiler offen', 'nicht angegeben', 'ein Foto aus den Dateien'],
    ])
  })

  it('stay together where this version of the application does not know the form', () => {
    const unknown = { ...protocol, definitionVersion: 99 }

    expect(onCard({ one: 'a' }, {}, { two: 'b' }, {}, unknown)).toEqual({
      answers: [['Eingetragene Werte', '2 Angaben', '0 Angaben', '1 Angabe']],
      taken: { one: 'a', two: 'b' },
    })
    expect(onCard({ one: 'a' }, {}, { one: 'a' }, {}, unknown).answers).toEqual([])
  })

  it('are left to the card itself where they cannot be read', () => {
    expect(
      protocolAnswers(
        client,
        { wanted: { values: 'kein Text eines Formulars' }, seen: {} } as unknown as SyncConflict,
        protocol,
        null,
      ),
    ).toBeNull()
  })
})

describe('the fields of a report on the card of a conflict', () => {
  const report = (
    wanted: FormValues,
    found: FormValues,
    versions: { readonly wanted?: number; readonly record: number | null },
  ) => {
    const said = reportAnswers(
      client,
      {
        wanted: {
          fieldValues: formValuesText(wanted),
          ...(versions.wanted !== undefined && { fieldsVersion: versions.wanted }),
        },
        seen: {},
      } as unknown as SyncConflict,
      { id: 'd-1', fieldsVersion: versions.record },
      formValuesText(found),
    )

    return {
      answers: said?.answers.map((each) => [each.label, each.wanted, each.found]),
      taken: readFormValues(said?.taken as string),
    }
  }

  it('go together in the version of the report', () => {
    expect(report({ field_1: 'Regen' }, { field_2: 12 }, { record: 1 })).toEqual({
      answers: [['Wetter', 'Regen', 'nicht angegeben']],
      taken: { field_1: 'Regen', field_2: 12 },
    })
  })

  it('go in alone where the other side filled in another version of them', () => {
    expect(
      report({ field_1: 'Regen' }, { field_1: 'Regen', field_2: 12 }, { wanted: 2, record: 1 }),
    ).toEqual({
      answers: [['field_2', 'nicht angegeben', '12']],
      taken: { field_1: 'Regen' },
    })
    // The same version on both sides: nothing of the other one is lost.
    expect(report({ field_1: 'Regen' }, { field_2: 12 }, { wanted: 1, record: 1 }).taken).toEqual({
      field_1: 'Regen',
      field_2: 12,
    })
  })
})
