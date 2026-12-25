import {
  type ApplianceFacts,
  attachmentEntity,
  attachmentVersionEntity,
  type BlockCircuit,
  type BlockField,
  chosenPhotos,
  circuitBlocks,
  coreForms,
  dayHint,
  dayLabel,
  type FieldValue,
  fieldsOf,
  type FormDefinition,
  type FormField,
  formRecordProblem,
  formRegistry,
  formValuesText,
  type FormValue,
  type FormValues,
  formatMeasured,
  formsForInstallation,
  type GroupBlock,
  type GroupField,
  inspectionDueAfter,
  type InstallationKind,
  type InstallationStructure,
  isApplianceFacts,
  isCalendarDay,
  isNextInspection,
  isProtocolPhoto,
  type IsoDate,
  limitVerdict,
  measuringConditions,
  type MeasuringConditions,
  type MeasurementField,
  measurementUnitSign,
  readApplianceFacts,
  type NumberField,
  partialDueCondition,
  partialTestSentence,
  readFormValues,
  repeatNouns,
  type RecordState,
  sealProblems,
  shownPhotoVersion,
  type SignatureValue,
  structureValues,
  templateValues,
  testsPart,
  tripCharacteristicLabel,
} from '@opengewerk/domain'
import { elektroForms, elektroRules } from '@opengewerk/gewerk-elektro'
import {
  Button,
  Field,
  FieldLabel,
  SelectField,
  SignaturePicture,
  Status,
  TextArea,
  statusIcons,
  useEntry,
} from '@opengewerk/platform-web'
import { amount, date, largestStored, scaledNumber, today } from '@opengewerk/platform-web/format'
import { useHoldUpdates } from '@opengewerk/platform-web/shell'
import { NotSent, SiteRow, SiteRows } from '@opengewerk/platform-web/site'
import {
  refusalFor,
  text,
  useBinnedRecords,
  useRecord,
  useRelated,
  useSync,
  useSyncStatus,
} from '@opengewerk/platform-web/sync'
import type { EditResult } from '@opengewerk/platform-web/sync'
import { Link } from '@tanstack/react-router'
import clsx from 'clsx'
import { Copy, Eye, Plus } from 'lucide-react'
import { useMemo, useRef, useState } from 'react'
import type { FormEvent, ReactNode } from 'react'

import type { SyncClient } from '../sync/client.js'
import { usePreview, useVersions } from './attachments.js'
import { useBlockCircuits } from './electrical.js'
import { mergedAnswers } from './merged-answers.js'
import type { Clash } from './merged-answers.js'
import { useBlockStrings, useInstallationStructure } from './photovoltaic.js'
import { voidSignature } from './void-signature.js'

/**
 * The test protocol of #79 on both entries, over the form engine of #78.
 *
 * One module for the office and the site, like the structure of an
 * installation: the site fills in a protocol in front of the board, without
 * a network, and the office finds it at the installation, reads it and prints
 * it. The form is drawn from its definition, field by field; nothing here
 * knows what a loop impedance is, only what a measured value with a limit is.
 *
 * The values travel as one field of JSON text through the outbox, so a form
 * keeps what is typed in a draft of its own and writes it when somebody saves:
 * a record written on every keystroke would put the whole protocol into the
 * outbox twice for every figure.
 */

/**
 * The forms this build fills in and reads, those of the core and of the trade
 * packages (#310); the server asks the same.
 */
export const protocolRegistry = formRegistry([...coreForms, ...elektroForms])

/** The limits the verdicts are asked of, the day of the test deciding which apply. */
export const protocolRules = elektroRules

const noDayOfProtocol = 'Der Tag des Protokolls ist kein Tag des Kalenders.'

export function definitionOf(record: RecordState): FormDefinition | null {
  const key = record['definitionKey']
  const version = record['definitionVersion']

  return typeof key === 'string' && typeof version === 'number'
    ? protocolRegistry.definitionFor(key, version)
    : null
}

export function valuesOf(record: RecordState): FormValues {
  return readFormValues(record['values']) ?? {}
}

/**
 * The answers as they leave with a screen that closes. A day typed by half is
 * none of the calendar, and the server refuses all of them for it: in its place
 * goes the one saved before, or none (#1363).
 */
export function withWholeDays(
  definition: FormDefinition,
  answers: FormValues,
  before: FormValues,
): FormValues {
  const whole = <Value,>(
    fields: readonly { readonly key: string; readonly kind: string }[],
    typed: Readonly<Record<string, Value>>,
    kept: Readonly<Record<string, Value>>,
  ): Readonly<Record<string, Value>> =>
    Object.fromEntries(
      Object.entries(typed).flatMap(([key, value]) => {
        const day = fields.some((field) => field.key === key && field.kind === 'date')
        const stands = !day || isCalendarDay(value) ? value : kept[key]

        return stands === undefined || (day && !isCalendarDay(stands)) ? [] : [[key, stands]]
      }),
    )
  const fields = fieldsOf(definition)

  return Object.fromEntries(
    Object.entries(whole(fields, answers, before)).map(([key, value]) => {
      const group = fields.find((field) => field.key === key)
      const earlier = blocksOf(before[key])

      return [
        key,
        group?.kind !== 'group'
          ? value
          : blocksOf(value).map((block) => ({
              ...block,
              values: whole(
                group.fields,
                block.values,
                // The same block is the one of its circuit; a free one has nothing to tell it by.
                // Without the key as well, which the server takes for a free one.
                (typeof block.circuitId === 'string'
                  ? earlier.find((each) => each.circuitId === block.circuitId)
                  : undefined
                )?.values ?? {},
              ),
            })),
      ]
    }),
  )
}

export function isSigned(record: RecordState): boolean {
  return record['status'] === 'signed'
}

/**
 * What a protocol says at its top while the sync holds a conflict about it
 * that nobody has decided (#1367), null while there is none. It can be signed
 * all the same: the decision needs a connection, and the cellar has none.
 * `signing` is what a signature decides about it, null where the protocol has
 * one or there is no version to choose.
 */
export function useConflictNotice(
  record: RecordState,
): { readonly waiting: string; readonly signing: string | null } | null {
  const { conflicts } = useSyncStatus()
  const open = conflicts.filter(
    (conflict) => conflict.entity === 'form_records' && conflict.recordId === record['id'],
  )

  return open.length === 0
    ? null
    : {
        waiting:
          open.length === 1
            ? 'Für dieses Protokoll wartet ein Konflikt auf eine Entscheidung.'
            : `Für dieses Protokoll warten ${String(open.length)} Konflikte auf eine Entscheidung.`,
        signing:
          isSigned(record) || open.every((conflict) => voidSignature(conflict) !== null)
            ? null
            : 'Nach der Unterschrift lässt sich die Fassung vom Gerät nicht mehr übernehmen.',
      }
}

/** The protocols of an installation, or of an appliance of the register (#303), the newest test first. */
export function useProtocols(
  id: string | undefined,
  field: 'installationId' | 'applianceId' = 'installationId',
): readonly RecordState[] {
  const related = useRelated('form_records', field, id)

  return useMemo(
    () =>
      [...related].sort(
        (left, right) =>
          text(right, 'performedOn').localeCompare(text(left, 'performedOn')) ||
          String(right['id']).localeCompare(String(left['id'])),
      ),
    [related],
  )
}

/** What a circuit is protected by, as a line under its designation: "B 16 A, 30 mA". */
export function circuitProtection(circuit: BlockCircuit): string | null {
  const breaker =
    circuit.ratedCurrentMilli === null
      ? null
      : [
          circuit.tripCharacteristic ? tripCharacteristicLabel[circuit.tripCharacteristic] : null,
          `${amount(circuit.ratedCurrentMilli)} A`,
        ]
          .filter((part): part is string => part !== null)
          .join(' ')
  const rcd =
    circuit.ratedResidualCurrentMilli === null
      ? null
      : `${String(circuit.ratedResidualCurrentMilli)} mA`
  const parts = [breaker, rcd].filter((part): part is string => part !== null)

  return parts.length === 0 ? null : parts.join(', ')
}

/**
 * Only what the new definition takes over itself, for values carried from a
 * form of an older version or from another form (1.3): a key it does not
 * have would make the new form refused, a key of another kind or a choice it
 * does not offer would be a value it cannot hold, and what it does not mark
 * to take over starts empty, whatever the template marked.
 */
export function takenOver(
  definition: FormDefinition,
  templateDefinition: FormDefinition,
  values: FormValues,
): FormValues {
  const kept: Record<string, FormValue> = {}
  const before = new Map(fieldsOf(templateDefinition).map((field) => [field.key, field]))
  const fits = (field: BlockField, earlier: FormField | undefined, value: FormValue) =>
    field.carry === true &&
    earlier?.kind === field.kind &&
    (field.kind !== 'choice' || field.options.some((option) => option.value === value))

  for (const field of fieldsOf(definition)) {
    const value = values[field.key]
    const earlier = before.get(field.key)

    if (value === undefined || earlier?.kind !== field.kind) {
      continue
    }

    if (field.kind === 'group') {
      const nestedBefore = earlier.kind === 'group' ? earlier.fields : []

      kept[field.key] = (Array.isArray(value) ? (value as readonly GroupBlock[]) : []).map(
        (block) => ({
          ...block,
          values: Object.fromEntries(
            Object.entries(block.values).filter(([key, entry]) => {
              const nested = field.fields.find((candidate) => candidate.key === key)

              return (
                nested !== undefined &&
                fits(
                  nested,
                  nestedBefore.find((candidate) => candidate.key === key),
                  entry as FormValue,
                )
              )
            }),
          ),
        }),
      )
      continue
    }

    if (field.kind !== 'signature' && fits(field, earlier, value)) {
      kept[field.key] = value
    }
  }

  return kept
}

/**
 * The values a new protocol starts with: those of the last one where it is
 * taken as the template (#79), without what was measured and signed, every
 * group per circuit laid over the chart as it is now, and what the definition
 * takes from the structure of the installation as it is now (#304).
 */
export function startingValues(
  definition: FormDefinition,
  circuits: readonly (BlockCircuit & { readonly id: string })[],
  template: RecordState | null,
  structure: InstallationStructure | null = null,
  strings: readonly (BlockCircuit & { readonly id: string })[] = [],
): FormValues {
  const templateDefinition = template ? definitionOf(template) : null
  const carried =
    template && templateDefinition
      ? takenOver(
          definition,
          templateDefinition,
          templateValues(templateDefinition, valuesOf(template)),
        )
      : {}
  const values: Record<string, FormValue> = {
    ...carried,
    ...(structure ? structureValues(definition, structure) : {}),
  }

  for (const field of fieldsOf(definition)) {
    // A group per circuit over the chart, a group per string over the PV structure (#305).
    if (field.kind === 'group' && field.repeat !== 'free') {
      const blocks = values[field.key]

      values[field.key] = circuitBlocks(
        Array.isArray(blocks) ? (blocks as readonly GroupBlock[]) : [],
        field.repeat === 'circuits' ? circuits : strings,
      )
    }
  }

  return values
}

/**
 * A new protocol at an installation, or at an appliance of the register
 * (#303), through the outbox like everything written on site.
 */
export async function startProtocol(
  client: SyncClient,
  input: {
    readonly definition: FormDefinition
    readonly subject: { readonly installationId: string } | { readonly applianceId: string }
    readonly jobId: string | null
    readonly circuits: readonly (BlockCircuit & { readonly id: string })[]
    readonly template: RecordState | null
    /** What the structure of the installation says, where the form starts from it (#304). */
    readonly structure?: InstallationStructure | null
    /** The strings of a PV system, for a group that repeats over them (#305). */
    readonly strings?: readonly (BlockCircuit & { readonly id: string })[]
  },
): Promise<EditResult> {
  return client.create('form_records', {
    definitionKey: input.definition.key,
    definitionVersion: input.definition.version,
    ...input.subject,
    jobId: input.jobId,
    performedOn: today(),
    status: 'draft',
    values: formValuesText(
      startingValues(
        input.definition,
        input.circuits,
        input.template,
        input.structure ?? null,
        input.strings ?? [],
      ),
    ),
  })
}

/** Why a group has no blocks, in the words of the list it repeats over. */
export function noBlocksSentence(repeat: GroupField['repeat']): string {
  return repeat === 'circuits'
    ? 'Die Anlage hat kein Stromkreisverzeichnis, aus dem die Blöcke kommen.'
    : repeat === 'pv_strings'
      ? 'Die PV-Anlage hat noch keinen String, aus dem die Blöcke kommen.'
      : 'Noch kein Block.'
}

/** What one block of a group is called: a circuit, a string, or a block of its own (#305). */
export function blockNoun(repeat: GroupField['repeat']): string {
  return repeat === 'free' ? 'Block' : repeatNouns[repeat].one
}

/** Whether a form takes anything over from a template; a commissioning protocol does not (#304). */
function takesOver(definition: FormDefinition): boolean {
  return fieldsOf(definition).some(
    (field) =>
      field.carry === true ||
      (field.kind === 'group' && field.fields.some((nested) => nested.carry === true)),
  )
}

/**
 * The protocols of an installation, and the way to a new one: blank, or with
 * the last one as its template, which keeps what describes the installation
 * and the test and leaves out what was measured.
 */
export function ProtocolsList({
  installationId,
  applianceId,
  jobId,
  pathOf,
  onStarted,
}: {
  /** The installation the protocols hang on; or, for the test of an appliance, */
  readonly installationId?: string
  /** the appliance of the register (#303). */
  readonly applianceId?: string
  readonly jobId: string | null
  /** Where a protocol opens, on the entry that shows the list. */
  readonly pathOf: (recordId: string) => string
  readonly onStarted: (recordId: string) => void
}) {
  const client = useSync()
  const entry = useEntry()
  const protocols = useProtocols(
    applianceId ?? installationId,
    applianceId === undefined ? 'installationId' : 'applianceId',
  )
  // The last signed one, of whichever form: a recurring inspection takes over
  // from the first what both know (1.3). A draft is a test nobody has vouched
  // for yet, and a form of another version of OpenGewerk cannot be read.
  const template =
    protocols.find((protocol) => isSigned(protocol) && definitionOf(protocol) !== null) ?? null
  const circuits = useBlockCircuits(installationId)
  const installation = useRecord('installations', installationId)
  const structure = useInstallationStructure(installationId)
  const strings = useBlockStrings(installationId)
  // The forms of what the list belongs to: the protocols of an installation,
  // those for its kind among them (#304), or the test of an appliance.
  const subject = applianceId === undefined ? 'installation' : 'appliance'
  const definitions =
    subject === 'installation'
      ? formsForInstallation(
          protocolRegistry.current(),
          installation ? (text(installation, 'kind') as InstallationKind) : null,
        )
      : protocolRegistry.current().filter((definition) => definition.attachesTo === subject)
  const nothingYet =
    subject === 'appliance'
      ? 'An diesem Gerät gibt es noch kein Prüfprotokoll.'
      : 'An dieser Anlage gibt es noch kein Prüfprotokoll.'
  const [trouble, setTrouble] = useState<string | null>(null)
  const [working, setWorking] = useState(false)

  async function start(definition: FormDefinition, template: RecordState | null) {
    setWorking(true)
    setTrouble(null)

    try {
      const made = await startProtocol(client, {
        definition,
        subject:
          applianceId === undefined ? { installationId: installationId ?? '' } : { applianceId },
        jobId,
        circuits,
        template,
        structure,
        strings,
      })

      if (made.outcome === 'refused') {
        setTrouble(refusalFor(made))
      } else {
        onStarted(made.id)
      }
    } finally {
      setWorking(false)
    }
  }

  if (entry === 'office') {
    // The card "Prüfprotokolle" of the record of an installation, as the
    // canvas draws it (#219): a line per protocol with its day and its state,
    // then the way to a new one, and to one that starts from the last.
    return (
      <div className="flex flex-col gap-2.5">
        {protocols.length === 0 ? (
          <p className="text-[13px] leading-[1.4] text-ink-muted">{nothingYet}</p>
        ) : (
          <ul>
            {/* In the order they were done, as the card lists them, so that the
                newest stands right above the way to the next. */}
            {[...protocols].reverse().map((protocol) => {
              const id = String(protocol['id'])

              return (
                <li
                  key={id}
                  className="flex flex-wrap items-center gap-x-2.5 gap-y-1 border-b border-row py-2 last:border-b-0"
                >
                  <Link
                    to={pathOf(id)}
                    className="text-[14px] font-medium text-copper-text underline underline-offset-2"
                  >
                    {definitionOf(protocol)?.title ?? 'Formular einer anderen Fassung'}
                  </Link>
                  <div className="grow" />
                  <span className="numeric text-[13px] text-ink-faint">
                    {date(protocol['performedOn'])}
                    {client.isPending('form_records', id) ? ', noch nicht übertragen' : ''}
                  </span>
                  {isSigned(protocol) ? (
                    <Status tone="done" icon={statusIcons.sign}>
                      Unterschrieben
                    </Status>
                  ) : (
                    <Status tone="draft">Entwurf</Status>
                  )}
                </li>
              )
            })}
          </ul>
        )}

        {subject === 'installation' && circuits.length === 0 ? (
          <p className="text-[13px] leading-[1.4] text-ink-muted">
            Gemessen wird je Stromkreis aus dem Stromkreisverzeichnis. Solange die Anlage keinen
            hat, bleibt der Teil "Messen" leer.
          </p>
        ) : null}

        {definitions.map((definition) => {
          return (
            <div key={definition.key} className="flex flex-col items-start gap-2.5">
              <Button
                icon={Plus}
                disabled={working}
                onClick={() => {
                  void start(definition, null)
                }}
              >
                {`${definition.title} anlegen`}
              </Button>
              {template && takesOver(definition) ? (
                <button
                  type="button"
                  disabled={working}
                  onClick={() => {
                    void start(definition, template)
                  }}
                  className="inline-flex cursor-pointer items-center gap-1.5 text-[13px] text-copper-text underline underline-offset-2"
                >
                  <Copy size={14} strokeWidth={1.9} aria-hidden="true" />
                  {`Mit dem Protokoll vom ${date(template['performedOn'])} als Vorlage`}
                </button>
              ) : null}
            </div>
          )
        })}

        {trouble ? (
          <p role="alert" className="text-[13px] font-semibold text-conflict">
            {trouble}
          </p>
        ) : null}
      </div>
    )
  }

  // On site the rows of the card "Anlage" (#219): the protocol, its day and
  // whether it is signed, then the way to a new one and to one that starts
  // from the last.
  return (
    <div className="flex flex-col gap-2.5">
      {protocols.length === 0 ? (
        <p className="py-2 text-[16px] leading-[1.45] text-ink-muted">{nothingYet}</p>
      ) : (
        <SiteRows>
          {protocols.map((protocol) => {
            const id = String(protocol['id'])

            return (
              <SiteRow
                key={id}
                to={pathOf(id)}
                title={definitionOf(protocol)?.title ?? 'Formular einer anderen Fassung'}
                meta={
                  <>
                    {`${date(protocol['performedOn'])}, ${isSigned(protocol) ? 'unterschrieben' : 'Entwurf'}`}
                    {client.isPending('form_records', id) ? (
                      <>
                        {', '}
                        <NotSent />
                      </>
                    ) : null}
                  </>
                }
              />
            )
          })}
        </SiteRows>
      )}

      {subject === 'installation' && circuits.length === 0 ? (
        <p className="text-[16px] leading-[1.45] text-ink-muted">
          Gemessen wird je Stromkreis aus dem Stromkreisverzeichnis. Solange die Anlage keinen hat,
          bleibt der Teil "Messen" leer.
        </p>
      ) : null}

      {definitions.map((definition) => {
        return (
          <div key={definition.key} className="flex flex-col gap-1">
            <Button
              wide
              height={52}
              icon={Plus}
              disabled={working}
              onClick={() => {
                void start(definition, null)
              }}
            >
              {`${definition.title} anlegen`}
            </Button>
            {template && takesOver(definition) ? (
              <Button
                tone="quiet"
                wide
                height={44}
                disabled={working}
                onClick={() => {
                  void start(definition, template)
                }}
              >
                {`Mit dem Protokoll vom ${date(template['performedOn'])} als Vorlage`}
              </Button>
            ) : null}
          </div>
        )
      })}

      {trouble ? (
        <p role="alert" className="text-body font-semibold text-conflict">
          {trouble}
        </p>
      ) : null}
    </div>
  )
}

/** How a limit reads under a value, with the place it comes from. */
export function Verdict({
  field,
  value,
  circuit,
  appliance = null,
  conditions,
  performedOn,
}: {
  readonly field: MeasurementField
  readonly value: FieldValue | undefined
  readonly circuit: BlockCircuit | null
  /** The appliance a test after DGUV Vorschrift 3 is done at (#303). */
  readonly appliance?: ApplianceFacts | null
  /** Where the circuit was measured, from its block and the protocol (#1022). */
  readonly conditions?: MeasuringConditions
  readonly performedOn: string
}) {
  if (!field.limit) {
    return null
  }

  const verdict = limitVerdict(field, typeof value === 'number' ? value : null, {
    rules: protocolRules,
    on: performedOn,
    circuit,
    appliance,
    conditions,
  })

  return (
    <p
      className={clsx(
        'text-table',
        verdict.within === false ? 'font-semibold text-conflict' : 'text-ink-muted',
      )}
    >
      {verdict.text}
      {verdict.source ? ` Quelle: ${verdict.source}.` : null}
    </p>
  )
}

/**
 * What stands in the input of a figure: as somebody typed it, also while it
 * does not read as one. Where the value is changed elsewhere meanwhile, the
 * input shows the new one, except over a text that does not read yet: that
 * would be gone without a word, and says what is entered by now instead.
 */
export function useFigure(
  value: FieldValue | undefined,
  problemOf: (value: number) => string | undefined = () => undefined,
) {
  const shown = (behind: FieldValue | undefined) => ({
    typed: typeof behind === 'number' ? amount(behind) : '',
    problem: typeof behind === 'number' ? problemOf(behind) : undefined,
    /** The value behind it, which moves on by itself where it is changed elsewhere. */
    behind,
    unread: false,
    movedOn: false,
  })
  const [figure, setFigure] = useState(() => shown(value))

  if (!Object.is(figure.behind, value)) {
    setFigure(figure.unread ? { ...figure, behind: value, movedOn: true } : shown(value))
  }

  return {
    typed: figure.typed,
    problem: figure.movedOn
      ? `${figure.problem ?? ''} Inzwischen ist eingetragen: ${typeof value === 'number' ? amount(value) : 'nichts'}.`
      : figure.problem,
    /** Typed, and what it reads as; undefined for an input that was emptied. */
    reads: (typed: string, as: number | undefined) => {
      setFigure({ typed, problem: undefined, behind: as, unread: false, movedOn: false })
    },
    /** Typed, and no figure yet: the value stays what it was. */
    doesNotRead: (typed: string, problem: string) => {
      setFigure({ typed, problem, behind: value, unread: true, movedOn: false })
    },
  }
}

/**
 * A figure as typed, kept as text until it reads as one. A value that does
 * not read is not written into the draft, and the field says so; the draft
 * keeps the last one that did.
 */
function FigureInput({
  field,
  value,
  placesOfField = false,
  onChange,
}: {
  readonly field: NumberField | MeasurementField
  readonly value: FieldValue | undefined
  /**
   * Takes no more places than the field shows (#1090): a report keeps the
   * places of its field, and "25,5" in a field of none would read "26 km"
   * before the signature. A protocol takes every place that was measured.
   */
  readonly placesOfField?: boolean
  readonly onChange: (value: number | undefined) => void
}) {
  const places = placesOfField ? field.decimals : 3

  // A value with more places than the field, as a device of an earlier
  // version may have written it, says so from the start as typing it would.
  const figure = useFigure(value, (shown) =>
    shown % 10 ** (3 - places) !== 0 ? tooManyPlaces(places) : undefined,
  )

  return (
    <Field
      label={`${field.label} in ${measurementUnitSign[field.unit]}`}
      hint={field.hint}
      inputMode="decimal"
      autoComplete="off"
      numeric
      value={figure.typed}
      problem={figure.problem}
      onChange={(event) => {
        const input = event.target.value
        const read = scaledNumber(input, places)
        // Read in the places of its field, a figure is still kept in
        // thousandths, and there "3000000" km is above the largest figure
        // any input takes (`largestStored`), as it was before #1090.
        const stored = read === null ? null : read * 10 ** (3 - places)

        if (input.trim() === '') {
          figure.reads(input, undefined)
          onChange(undefined)
        } else if (stored === null || Math.abs(stored) > largestStored) {
          figure.doesNotRead(
            input,
            read === null && places < 3 && scaledNumber(input, 3) !== null
              ? tooManyPlaces(places)
              : 'Eine Zahl, etwa 0,85.',
          )
        } else {
          figure.reads(input, stored)
          onChange(stored)
        }
      }}
    />
  )
}

/** What a field of a report says when more places are typed than it shows (#1090). */
function tooManyPlaces(places: number): string {
  return places === 0
    ? 'Eine ganze Zahl, ohne Nachkommastellen.'
    : `Höchstens ${places === 1 ? 'eine Nachkommastelle' : `${String(places)} Nachkommastellen`}.`
}

const unanswered = { value: '', label: 'nicht angegeben' } as const

/**
 * One field of a section or a block, as an input. Also the input of the
 * fields a business gives its reports (#78), which are text, numbers,
 * choices and yes or no and so never ask for a circuit or a photo.
 */
export function FieldInput({
  field,
  value,
  circuit,
  appliance = null,
  conditions,
  performedOn,
  partOnly = false,
  photos,
  placesOfField = false,
  onChange,
}: {
  readonly field: BlockField
  readonly value: FieldValue | undefined
  readonly circuit: BlockCircuit | null
  readonly appliance?: ApplianceFacts | null
  readonly conditions?: MeasuringConditions
  readonly performedOn: string
  /** The protocol tests only a part of the installation, whose day counts only where it is the sooner (#814, #822). */
  readonly partOnly?: boolean
  readonly photos: readonly PhotoOption[]
  /** A figure takes no more places than its field shows, as a report keeps them (#1090). */
  readonly placesOfField?: boolean
  readonly onChange: (value: FieldValue | undefined) => void
}) {
  switch (field.kind) {
    case 'text':
      return field.multiline ? (
        <TextArea
          label={field.label}
          hint={field.hint}
          value={typeof value === 'string' ? value : ''}
          onChange={(event) => {
            onChange(event.target.value === '' ? undefined : event.target.value)
          }}
        />
      ) : (
        <Field
          label={field.label}
          hint={field.hint}
          autoComplete="off"
          value={typeof value === 'string' ? value : ''}
          onChange={(event) => {
            onChange(event.target.value === '' ? undefined : event.target.value)
          }}
        />
      )
    case 'number':
      return isNextInspection(field) ? (
        <div className="flex flex-col gap-1">
          <FigureInput
            field={field}
            value={value}
            placesOfField={placesOfField}
            onChange={onChange}
          />
          <NextInspection performedOn={performedOn} value={value} partOnly={partOnly} />
        </div>
      ) : (
        <FigureInput
          field={field}
          value={value}
          placesOfField={placesOfField}
          onChange={onChange}
        />
      )
    case 'measurement':
      return (
        <div className="flex flex-col gap-1">
          <FigureInput field={field} value={value} onChange={onChange} />
          <Verdict
            field={field}
            value={value}
            circuit={circuit}
            appliance={appliance}
            conditions={conditions}
            performedOn={performedOn}
          />
        </div>
      )
    case 'choice':
      return (
        <SelectField
          label={field.label}
          hint={field.hint}
          value={typeof value === 'string' ? value : ''}
          options={[unanswered, ...field.options]}
          onChange={(chosen) => {
            onChange(chosen === '' ? undefined : chosen)
          }}
        />
      )
    case 'yes_no':
      return (
        <SelectField
          label={field.label}
          hint={field.hint}
          value={value === true ? 'yes' : value === false ? 'no' : ''}
          options={[unanswered, { value: 'yes', label: 'ja' }, { value: 'no', label: 'nein' }]}
          onChange={(chosen) => {
            onChange(chosen === 'yes' ? true : chosen === 'no' ? false : undefined)
          }}
        />
      )
    case 'photo':
      return (
        <SelectField
          label={field.label}
          hint={
            field.hint ??
            (appliance
              ? 'Ein Foto aus den Dateien des Geräts.'
              : 'Ein Foto aus den Dateien der Anlage.')
          }
          value={typeof value === 'string' ? value : ''}
          options={[{ value: '', label: 'keines' }, ...photos]}
          onChange={(chosen) => {
            onChange(chosen === '' ? undefined : chosen)
          }}
        />
      )
    case 'date':
      return (
        <Field
          label={field.label}
          hint={field.hint}
          type="date"
          value={typeof value === 'string' ? value : ''}
          onChange={(event) => {
            onChange(event.target.value === '' ? undefined : event.target.value)
          }}
        />
      )
  }
}

/** A value as it is read, for a protocol that is signed. */
export function shownValue(
  field: BlockField,
  value: FieldValue | undefined,
  photos: readonly PhotoOption[],
): string {
  if (value === undefined) {
    return 'nicht angegeben'
  }

  switch (field.kind) {
    case 'text':
      return typeof value === 'string' ? value : ''
    case 'number':
    case 'measurement':
      return typeof value === 'number' ? formatMeasured(value, field.unit, field.decimals) : ''
    case 'choice':
      return field.options.find((option) => option.value === value)?.label ?? ''
    case 'yes_no':
      return value === true ? 'ja' : 'nein'
    case 'photo':
      return photos.find((photo) => photo.value === value)?.label ?? 'ein Foto aus den Dateien'
    case 'date':
      return typeof value === 'string' ? date(value) : ''
  }
}

/** An answer changed elsewhere as well, with what was saved there. */
export function clashText(
  { block, field, key, theirs }: Clash,
  photos: readonly PhotoOption[],
): string {
  if (block !== null && field?.kind === 'group') {
    return `${blockNoun(field.repeat)} ${circuitText(block)}`
  }

  const label = [block === null ? null : blockHeading(block, 0), field?.label ?? key]
    .filter(Boolean)
    .join(', ')

  // A signature and a group say more than fits into a sentence.
  return field === null || field.kind === 'signature' || field.kind === 'group'
    ? label
    : `${label}: ${shownValue(field, theirs as FieldValue | undefined, photos)}`
}

/**
 * The photo a protocol names, as a picture (#817): the version its page
 * prints, from this device where it has the picture.
 */
function ChosenPhoto({ photo }: { readonly photo: PhotoOption | undefined }) {
  const href = usePreview(photo?.version)

  return href && photo?.version && isProtocolPhoto(text(photo.version, 'mediaType')) ? (
    <img
      src={href}
      alt={photo.label}
      className="max-h-60 max-w-full self-start rounded-[4px] border border-line object-contain"
    />
  ) : null
}

export function FieldText({
  field,
  value,
  circuit,
  appliance = null,
  conditions,
  performedOn,
  partOnly = false,
  photos,
}: {
  readonly field: BlockField
  readonly value: FieldValue | undefined
  readonly circuit: BlockCircuit | null
  readonly appliance?: ApplianceFacts | null
  readonly conditions?: MeasuringConditions
  readonly performedOn: string
  readonly partOnly?: boolean
  readonly photos: readonly PhotoOption[]
}) {
  return (
    <div className="flex flex-col gap-1">
      <FieldLabel>{field.label}</FieldLabel>
      <p className={clsx('text-body whitespace-pre-line', value === undefined && 'text-ink-muted')}>
        {shownValue(field, value, photos)}
      </p>
      {field.kind === 'photo' ? (
        <ChosenPhoto photo={photos.find((photo) => photo.value === value)} />
      ) : null}
      {field.kind === 'measurement' ? (
        <Verdict
          field={field}
          value={value}
          circuit={circuit}
          appliance={appliance}
          conditions={conditions}
          performedOn={performedOn}
        />
      ) : isNextInspection(field) ? (
        <NextInspection performedOn={performedOn} value={value} partOnly={partOnly} />
      ) : null}
    </div>
  )
}

/**
 * The day the interval to the next inspection comes to, under its field
 * (#301): the deadline engine reminds of the same day once the protocol is
 * signed. After a test of a part of the installation the line says that the
 * deadline of the whole stands (#814), and with an interval that its day
 * holds only where it is the sooner (#822).
 */
export function NextInspection({
  performedOn,
  value,
  partOnly = false,
}: {
  readonly performedOn: string
  readonly value: FieldValue | undefined
  readonly partOnly?: boolean
}) {
  const due = inspectionDueAfter(performedOn as IsoDate, value)

  if (due === null) {
    return partOnly ? <p className="text-table text-ink-muted">{partialTestSentence}</p> : null
  }

  return (
    <p className="text-table text-ink-muted">
      {partOnly
        ? `Nächste Prüfung bis zum ${date(due)}, ${partialDueCondition}.`
        : `Nächste Prüfung bis zum ${date(due)}.`}
    </p>
  )
}

export function blocksOf(value: FormValue | undefined): readonly GroupBlock[] {
  return Array.isArray(value) ? (value as readonly GroupBlock[]) : []
}

/** The name of a block: its circuit and what hangs on it, or its place among free ones. */
export function blockHeading(block: GroupBlock, index: number): string {
  return block.circuit
    ? [block.circuit.designation, block.circuit.consumer].filter(Boolean).join(' ')
    : `Block ${String(index + 1)}`
}

/** What a block took over from the circuit chart, in one line. */
export const circuitText = (block: GroupBlock | undefined): string =>
  block?.circuit
    ? [blockHeading(block, 0), circuitProtection(block.circuit)].filter(Boolean).join(', ')
    : 'nicht angegeben'

/** How many fields of a block are filled in. */
export function filledIn(field: GroupField, block: GroupBlock): number {
  return field.fields.filter((nested) => block.values[nested.key] !== undefined).length
}

/**
 * How many measured values of a block lie outside their limits, judged in the
 * conditions its block and its protocol name (#1022).
 */
export function outsideIn(
  field: GroupField,
  block: GroupBlock,
  performedOn: string,
  form: FormValues | undefined,
): number {
  const conditions = measuringConditions(block.values, form)

  return field.fields.filter((nested) => {
    const value = block.values[nested.key]

    return (
      nested.kind === 'measurement' &&
      typeof value === 'number' &&
      limitVerdict(nested, value, {
        rules: protocolRules,
        on: performedOn,
        circuit: block.circuit,
        conditions,
      }).within === false
    )
  }).length
}

/**
 * One block of a group: a circuit and what was measured on it, folded to a
 * line so that sixty circuits stay a list somebody can find their way in.
 */
function BlockCard({
  field,
  block,
  index,
  form,
  performedOn,
  photos,
  editable,
  onChange,
  onRemove,
}: {
  readonly field: GroupField
  readonly block: GroupBlock
  readonly index: number
  /** The values of the whole protocol, whose earthing system a limit asks for (#1022). */
  readonly form: FormValues
  readonly performedOn: string
  readonly photos: readonly PhotoOption[]
  readonly editable: boolean
  readonly onChange: (block: GroupBlock) => void
  readonly onRemove: (() => void) | null
}) {
  const heading = blockHeading(block, index)
  const protection = block.circuit ? circuitProtection(block.circuit) : null
  const filled = filledIn(field, block)
  const outside = outsideIn(field, block, performedOn, form)
  const conditions = measuringConditions(block.values, form)

  return (
    <details className="rounded-card border border-line bg-surface">
      <summary className="flex flex-col gap-1 p-3 min-h-tap cursor-pointer">
        <span className="text-body font-semibold">{heading}</span>
        <span className={clsx('text-table', outside > 0 ? 'text-conflict' : 'text-ink-muted')}>
          {[
            protection,
            filled === 0
              ? 'noch nichts eingetragen'
              : `${String(filled)} von ${String(field.fields.length)} eingetragen`,
            outside === 0
              ? null
              : outside === 1
                ? '1 Wert außerhalb'
                : `${String(outside)} Werte außerhalb`,
          ]
            .filter((part): part is string => part !== null)
            .join(', ')}
        </span>
      </summary>
      <div className="flex flex-col gap-4 px-3 pb-3">
        {field.fields.map((nested) =>
          editable ? (
            <FieldInput
              key={nested.key}
              field={nested}
              value={block.values[nested.key]}
              circuit={block.circuit}
              conditions={conditions}
              performedOn={performedOn}
              photos={photos}
              onChange={(value) => {
                const values: Record<string, FieldValue> = { ...block.values }

                if (value === undefined) {
                  delete values[nested.key]
                } else {
                  values[nested.key] = value
                }

                onChange({ ...block, values })
              }}
            />
          ) : (
            <FieldText
              key={nested.key}
              field={nested}
              value={block.values[nested.key]}
              circuit={block.circuit}
              conditions={conditions}
              performedOn={performedOn}
              photos={photos}
            />
          ),
        )}
        {onRemove ? (
          <Button tone="quiet" onClick={onRemove}>
            Block entfernen
          </Button>
        ) : null}
      </div>
    </details>
  )
}

/** A repeating group: its blocks, and for one per circuit the way to follow the chart. */
function GroupSection({
  field,
  value,
  form,
  circuits,
  performedOn,
  photos,
  editable,
  onChange,
}: {
  readonly field: GroupField
  readonly value: FormValue | undefined
  readonly form: FormValues
  readonly circuits: readonly (BlockCircuit & { readonly id: string })[]
  readonly performedOn: string
  readonly photos: readonly PhotoOption[]
  readonly editable: boolean
  readonly onChange: (blocks: readonly GroupBlock[]) => void
}) {
  const blocks = blocksOf(value)
  const followed = field.repeat === 'circuits' ? circuitBlocks(blocks, circuits) : blocks
  const behind =
    editable &&
    field.repeat === 'circuits' &&
    formValuesText({ blocks: followed }) !== formValuesText({ blocks })

  return (
    <div className="flex flex-col gap-2">
      {behind ? (
        <div className="flex flex-col gap-2 p-3 rounded-card border border-line bg-surface-sunken">
          <p className="text-body">
            Das Stromkreisverzeichnis der Anlage hat sich geändert, seit die Blöcke angelegt wurden.
          </p>
          <Button
            tone="secondary"
            onClick={() => {
              onChange(followed)
            }}
          >
            Stromkreise übernehmen
          </Button>
        </div>
      ) : null}

      {blocks.length === 0 ? (
        <p className="text-body text-ink-muted">{noBlocksSentence(field.repeat)}</p>
      ) : (
        blocks.map((block, index) => (
          <BlockCard
            key={block.circuitId ?? `free-${String(index)}`}
            field={field}
            block={block}
            index={index}
            form={form}
            performedOn={performedOn}
            photos={photos}
            editable={editable}
            onChange={(changed) => {
              onChange(blocks.map((entry, at) => (at === index ? changed : entry)))
            }}
            onRemove={
              editable && field.repeat === 'free'
                ? () => {
                    onChange(blocks.filter((_, at) => at !== index))
                  }
                : null
            }
          />
        ))
      )}

      {editable && field.repeat === 'free' ? (
        <Button
          tone="secondary"
          onClick={() => {
            onChange([...blocks, { circuitId: null, circuit: null, values: {} }])
          }}
        >
          Block hinzufügen
        </Button>
      ) : null}
    </div>
  )
}

function SignatureText({
  field,
  value,
}: {
  readonly field: FormField
  readonly value: FormValue | undefined
}) {
  const signature = value as SignatureValue | undefined

  return (
    <div className="flex flex-col gap-2">
      <FieldLabel>{field.label}</FieldLabel>
      {signature && typeof signature === 'object' && 'path' in signature ? (
        <>
          <SignaturePicture path={signature.path} label={`${field.label}, ${signature.name}`} />
          <p className="text-body">{`${signature.name}, ${date(signature.signedAt)}`}</p>
        </>
      ) : (
        <p className="text-body text-ink-muted">Noch nicht unterschrieben.</p>
      )}
    </div>
  )
}

/**
 * The pictures of an installation, for the field that takes a photo, or of
 * the job for a protocol at the job alone (#310).
 */
/**
 * A photo a protocol may name: its file, its title, and the version it shows
 * (#817), the same one the page of the protocol prints.
 */
export interface PhotoOption {
  readonly value: string
  readonly label: string
  readonly version?: RecordState
}

/** The sequence of a write the server stamped on a row, or null before it did. */
function sequenceOf(row: RecordState): number | null {
  const sequence = row['changeSequence']

  return typeof sequence === 'number' && sequence > 0 ? sequence : null
}

function usePhotos(
  installationId: string,
  applianceId: string,
  jobId: string,
  signed: {
    readonly id: string
    readonly at: number | null
    readonly named: readonly string[]
  } | null,
): readonly PhotoOption[] {
  const client = useSync()
  // The files of what was tested: the installation, the appliance of the
  // register (#817), or the job of an acceptance, and of them the pictures
  // the page of the protocol prints (`form-records.controller.ts`).
  const field = installationId ? 'installationId' : applianceId ? 'applianceId' : 'jobId'
  const subject = installationId || applianceId || jobId
  const attachments = useRelated('attachments', field, subject)
  // A signed protocol shows the files it names under the name of their
  // version, as its page does; they hang where they hung when it was signed
  // (opengewerk#934). One that went to the bin after the signature too, and
  // none that lay there before (opengewerk#937). One this device removed and
  // no pull has brought back (its `deletedAt` still empty) reaches the server
  // after a signature that has come back, so it counts as removed after it.
  const binned = useBinnedRecords('attachments')
  const versions = useVersions()

  return useMemo(
    () =>
      (signed
        ? [
            ...attachments,
            ...binned.filter(
              (attachment) =>
                attachment[field] === subject &&
                (signed.at === null
                  ? // A signature that waits or settles: only a file this
                    // device removed after it, which the server stamps after
                    // it too.
                    !attachment['deletedAt'] &&
                    client.isRecordedAfter(
                      attachmentEntity,
                      String(attachment['id']),
                      'form_records',
                      signed.id,
                      'delete',
                    )
                  : !attachment['deletedAt'] ||
                    (typeof attachment['changeSequence'] === 'number' &&
                      attachment['changeSequence'] > signed.at)),
            ),
          ].filter((attachment) => signed.named.includes(String(attachment['id'])))
        : attachments
      ).flatMap((attachment) => {
        // While the signature waits or settles, the newest version is the
        // one it will show, but none this device recorded after it: the
        // server stamps those after the signature too.
        const kept = (versions.get(String(attachment['id'])) ?? []).filter(
          (candidate) =>
            !signed ||
            signed.at !== null ||
            !client.isRecordedAfter(
              attachmentVersionEntity,
              String(candidate['id']),
              'form_records',
              signed.id,
              'create',
            ),
        )
        const version = shownPhotoVersion(kept, sequenceOf, signed ? signed.at : null)

        // A draft offers pictures alone; a signed protocol names what it
        // named, and shows a picture where its version is one.
        return version && (signed || isProtocolPhoto(text(version, 'mediaType')))
          ? [
              {
                value: String(attachment['id']),
                label: signed ? text(version, 'fileName') : text(attachment, 'title'),
                version,
              },
            ]
          : []
      }),
    [attachments, binned, client, field, subject, versions, signed],
  )
}

/** What the limits of a test are worked out from, of an appliance as the device holds it (#303). */
export function applianceFactsOf(appliance: RecordState | null): ApplianceFacts | null {
  const facts = appliance
    ? {
        protectionClass: appliance['protectionClass'],
        cordLengthMilli: appliance['cordLengthMilli'] ?? null,
        cordCrossSectionMilli: appliance['cordCrossSectionMilli'] ?? null,
        heatingPowerWatts: appliance['heatingPowerWatts'] ?? null,
      }
    : null

  return isApplianceFacts(facts) ? facts : null
}

/** What a screen needs of a protocol to show it and to save what is typed into it. */
export interface ProtocolDraft {
  readonly definition: FormDefinition | null
  readonly circuits: readonly (BlockCircuit & { readonly id: string })[]
  /** The appliance the test is done at, what its limits are worked out from (#303). */
  readonly appliance: ApplianceFacts | null
  /** Its record, for a screen that names it. */
  readonly applianceId: string | null
  readonly photos: readonly PhotoOption[]
  readonly editable: boolean
  readonly draft: FormValues
  /** The draft tests only a part of the installation and names no next inspection (#814). */
  readonly partOnly: boolean
  readonly set: (key: string, value: FormValue | undefined) => void
  readonly performedOn: string
  readonly setPerformedOn: (value: string) => void
  readonly unsaved: boolean
  readonly trouble: string | null
  readonly working: boolean
  /**
   * Whether what is typed is saved now, or was already: false when the form
   * refused it and says why in `trouble`, so a step that saves on leaving
   * knows to stay. With `leaving`, for a screen that closes whatever it says,
   * a day that is none does not hold back the rest: the day stays as it was.
   */
  readonly save: (how?: { readonly leaving: boolean }) => Promise<boolean>
}

/** The answers and the day of a protocol, as a screen and the record agree on them. */
interface Standing {
  readonly values: string
  readonly performedOn: string
}

/**
 * A protocol as a screen holds it, on site and in the office alike. What is
 * typed stays in a draft of the screen until somebody saves, and a save asks
 * the same question the server will, so a protocol it would refuse never
 * reaches the outbox.
 */
export function useProtocolDraft(record: RecordState): ProtocolDraft {
  const client = useSync()
  const definition = definitionOf(record)
  const installationId = text(record, 'installationId')
  const circuits = useBlockCircuits(installationId)
  const applianceId = text(record, 'applianceId') || null
  // A signature still in the outbox carries the stamp of the draft it was
  // laid over; the server stamps it after the versions sent before it, so
  // until then the newest version is the one it will show. So does one the
  // server took that no pull has brought back yet (opengewerk#937).
  const signedAt =
    isSigned(record) &&
    !client.isPending('form_records', String(record['id'])) &&
    !client.isSettling('form_records', String(record['id']))
      ? sequenceOf(record)
      : null
  const named = useMemo(
    () =>
      definition && isSigned(record) ? [...chosenPhotos(definition, valuesOf(record)).keys()] : [],
    [definition, record],
  )
  const signed = useMemo(
    () => (isSigned(record) ? { id: String(record['id']), at: signedAt, named } : null),
    [record, signedAt, named],
  )
  const photos = usePhotos(installationId, applianceId ?? '', text(record, 'jobId'), signed)
  const current = applianceFactsOf(useRecord('appliances', applianceId ?? undefined))
  // A signed test keeps the facts it was signed with (opengewerk#954), one
  // signed here before the server answered those it was sent with; a draft
  // follows the appliance.
  const appliance =
    (isSigned(record) ? readApplianceFacts(record['applianceFacts']) : null) ?? current
  const editable = !isSigned(record)
  // Read and written again, so that two texts of the same values compare
  // equal whoever wrote them.
  const saved = formValuesText(valuesOf(record))
  const [draft, setDraft] = useState<FormValues>(() => valuesOf(record))
  const [performedOn, setPerformedOn] = useState(text(record, 'performedOn'))
  const [base, setBase] = useState({ values: saved, performedOn: text(record, 'performedOn') })
  const [trouble, setTrouble] = useState<string | null>(null)
  const [working, setWorking] = useState(false)
  // The save on its way, with what the screen held then: null where the one
  // before was refused, and `base` still stands.
  const lastSave = useRef<Promise<Standing | null> | null>(null)

  // Which answers changed elsewhere the last save named instead of saving: the
  // next one means what stands here.
  const [told, setTold] = useState<readonly string[]>([])

  // A change that arrives from elsewhere, the office saving what the site has
  // open, replaces the draft only while nothing here is unsaved. Otherwise
  // the answers changed here go into it when they are saved (#1366).
  const unsaved = formValuesText(draft) !== base.values || performedOn !== base.performedOn

  // A new version of the application waits while something here is unsaved.
  useHoldUpdates(unsaved)

  if (!unsaved && (saved !== base.values || text(record, 'performedOn') !== base.performedOn)) {
    setBase({ values: saved, performedOn: text(record, 'performedOn') })
    setDraft(valuesOf(record))
    setPerformedOn(text(record, 'performedOn'))
    // What the last save named is taken over with it: nothing is left to
    // decide here, and the same answer typed later is a new question.
    setTold([])
    setTrouble(null)
  }

  function set(key: string, value: FormValue | undefined) {
    setDraft((current) => {
      const next: Record<string, FormValue> = { ...current }

      if (value === undefined) {
        delete next[key]
      } else {
        next[key] = value
      }

      return next
    })
  }

  /**
   * One save after the other: whoever types on and leaves while one is on its
   * way goes on from what that one put down. Put together over what the screen
   * still shows, it would be a conflict with the person's own.
   */
  function save({ leaving } = { leaving: false }): Promise<boolean> {
    const before = lastSave.current
    const saving = write(leaving, before).catch(() => {
      setTrouble('Auf diesem Gerät ließ sich das nicht speichern. Die Eingaben stehen noch da.')

      return false
    })
    const next = saving.then((done) =>
      done ? { values: formValuesText(draft), performedOn } : before,
    )

    lastSave.current = next
    void next.then(() => {
      if (lastSave.current === next) {
        lastSave.current = null
      }
    })

    return saving
  }

  async function write(leaving: boolean, before: Promise<Standing | null> | null) {
    const own = before ? await before : null
    const from = own ?? base
    const over = before ? (client.get('form_records', String(record['id'])) ?? record) : record
    const stands = formValuesText(valuesOf(over))
    const typed = formValuesText(draft)

    // Nothing typed, nothing to send: the button stays where it is drawn,
    // and a click on it writes no second copy of the same values.
    if (typed === from.values && performedOn === from.performedOn) {
      // What it said was about something that is taken back by now.
      setTrouble(null)

      return true
    }

    // What the record holds by now: somebody else may have changed it since
    // this screen took it over.
    const theirs = valuesOf(over)
    const earlier = readFormValues(from.values) ?? {}
    // Leaving, a day by half is none, wherever it stands.
    const whole = (answers: FormValues, kept: FormValues) =>
      leaving && definition ? withWholeDays(definition, answers, kept) : answers
    const merging = (standing: 'mine' | 'theirs' | 'before') =>
      definition
        ? mergedAnswers(
            definition,
            whole(draft, earlier),
            whole(earlier, {}),
            whole(theirs, {}),
            standing,
          )
        : { values: draft, clashes: [] }
    const { values: merged, clashes } = merging('mine')
    const values = formValuesText(merged)
    const typedDay = leaving && !isCalendarDay(performedOn) ? from.performedOn : performedOn
    const dayChanged = typedDay !== from.performedOn
    const theirDay = text(over, 'performedOn')
    const dayClashes = dayChanged && theirDay !== from.performedOn && theirDay !== typedDay
    const day = dayChanged ? typedDay : theirDay

    // Nothing to send where the other side saved the same, or a day alone was
    // typed by half: by what stands on the screen nothing is unsaved then.
    if (values === stands && !dayChanged) {
      setBase({ values: typed, performedOn })
      setTold([])
      setTrouble(null)

      return true
    }

    // A day emptied or typed by half the server refuses, and in the outbox
    // that would hold up everything behind it (#1363).
    // Leaving, it is one or stays what it was, and is not sent then. The answers
    // are asked for also where only the day goes: the server looks at the whole
    // protocol, and an earlier version let half a day stand in them.
    const problem =
      !leaving && !isCalendarDay(day)
        ? noDayOfProtocol
        : formRecordProblem(protocolRegistry, {
            definitionKey: definition?.key,
            definitionVersion: definition?.version,
            status: 'draft',
            values,
          })

    if (problem !== null) {
      setTrouble(problem)

      return false
    }

    // The same answer changed on both sides: said once, and then the person
    // who saves again decides (#1366).
    // Told apart by what stands there and not by what is said of it: two
    // photos of one title read the same, and so does a group filled in anew.
    const elsewhere = [
      ...(dayClashes && definition
        ? [{ said: `${dayLabel(definition)}: ${date(theirDay)}`, stands: theirDay }]
        : []),
      ...clashes.map((clash) => ({
        said: clashText(clash, photos),
        stands: JSON.stringify([
          clash.group,
          clash.block?.circuitId ?? null,
          clash.key,
          clash.theirs ?? null,
        ]),
      })),
    ]

    if (!leaving && elsewhere.some(({ stands }) => !told.includes(stands))) {
      setTold(elsewhere.map(({ stands }) => stands))
      setTrouble(
        `Noch nicht gespeichert, denn jemand anders hat inzwischen etwas anderes eingetragen. Noch einmal speichern, und es gilt, was hier steht. Gespeichert ist bisher: ${elsewhere.map(({ said }) => said).join('; ')}`,
      )

      return false
    }

    // Leaving, nobody is there any more to be asked. What only this side
    // changed goes ahead by itself: a conflict holds back the whole of a
    // change, and names only what collided. The rest goes as seen when the
    // draft began, comes back as a conflict, and both versions stay. As seen
    // then stand only the answers that collided: whatever differs from it is
    // the device's own on the card, and what the office entered is not.
    const contested = { values: leaving && clashes.length > 0, day: leaving && dayClashes }
    const agreed = contested.values ? formValuesText(merging('theirs').values) : values
    const parts = [
      {
        changes: {
          // Not what is unchanged here: somebody else may have changed it meanwhile.
          ...(agreed !== stands && { values: agreed }),
          ...(dayChanged && !contested.day && { performedOn: typedDay }),
        },
        // Put together over this. What came in as somebody saved is not in it,
        // and is not to be taken back without a word.
        seen: { values: over['values'], performedOn: over['performedOn'] },
      },
      {
        changes: {
          ...(contested.values && { values }),
          ...(contested.day && { performedOn: typedDay }),
        },
        seen: {
          ...(contested.values && { values: formValuesText(merging('before').values) }),
          ...(contested.day && { performedOn: from.performedOn }),
        },
      },
    ].filter(({ changes }) => Object.keys(changes).length > 0)

    setTrouble(null)
    setWorking(true)

    try {
      for (const { changes, seen } of parts) {
        const result = await client.update(
          'form_records',
          String(record['id']),
          changes,
          undefined,
          seen,
        )

        if (result.outcome === 'refused') {
          setTrouble(refusalFor(result))

          return false
        }
      }

      // By what stands on the screen: what the record holds beside it comes in then.
      setBase({ values: typed, performedOn })
      setTold([])

      return true
    } finally {
      setWorking(false)
    }
  }

  return {
    definition,
    circuits,
    appliance,
    applianceId,
    photos,
    editable,
    draft,
    partOnly: definition !== null && testsPart(definition, draft),
    set,
    performedOn,
    setPerformedOn,
    unsaved,
    trouble,
    working,
    save,
  }
}

/**
 * A protocol on screen: as a form while it is a draft, as text once it is
 * signed.
 *
 * `children` is what the entry puts under the form: the signature on site.
 */
export function ProtocolSheet({
  record,
  children,
}: {
  readonly record: RecordState
  readonly children?: (state: { readonly unsaved: boolean }) => ReactNode
}) {
  const {
    definition,
    circuits,
    appliance,
    photos,
    editable,
    draft,
    partOnly,
    set,
    performedOn,
    setPerformedOn,
    unsaved,
    trouble,
    working,
    save,
  } = useProtocolDraft(record)

  if (!definition) {
    return <UnknownVersion />
  }

  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(event: FormEvent) => {
        event.preventDefault()
        void save()
      }}
    >
      {editable ? (
        <Field
          label={dayLabel(definition)}
          type="date"
          hint={dayHint(definition)}
          value={performedOn}
          onChange={(event) => {
            setPerformedOn(event.target.value)
          }}
        />
      ) : null}

      {definition.sections.map((section) => (
        <section
          key={section.key}
          aria-label={section.title}
          className="flex flex-col gap-4 p-4 rounded-card border border-line bg-surface"
        >
          <div className="flex flex-col gap-1">
            <h2 className="text-body font-semibold">{section.title}</h2>
            {section.hint ? <p className="text-table text-ink-muted">{section.hint}</p> : null}
          </div>
          {section.fields.map((field) => {
            if (field.kind === 'group') {
              return (
                <GroupSection
                  key={field.key}
                  field={field}
                  value={draft[field.key]}
                  form={draft}
                  circuits={circuits}
                  performedOn={performedOn}
                  photos={photos}
                  editable={editable}
                  onChange={(blocks) => {
                    set(field.key, blocks)
                  }}
                />
              )
            }

            if (field.kind === 'signature') {
              return <SignatureText key={field.key} field={field} value={draft[field.key]} />
            }

            const value = draft[field.key] as FieldValue | undefined

            return editable ? (
              <FieldInput
                key={field.key}
                field={field}
                value={value}
                circuit={null}
                appliance={appliance}
                conditions={measuringConditions(null, draft)}
                performedOn={performedOn}
                partOnly={partOnly}
                photos={photos}
                onChange={(changed) => {
                  set(field.key, changed)
                }}
              />
            ) : (
              <FieldText
                key={field.key}
                field={field}
                value={value}
                circuit={null}
                appliance={appliance}
                conditions={measuringConditions(null, draft)}
                performedOn={performedOn}
                partOnly={partOnly}
                photos={photos}
              />
            )
          })}
        </section>
      ))}

      {trouble ? (
        <p role="alert" className="text-body font-semibold text-conflict">
          {trouble}
        </p>
      ) : null}

      {editable ? (
        <div className="sticky bottom-0 flex flex-col gap-2 py-3 bg-ground">
          {unsaved ? (
            <p className="text-table text-ink-muted">Nicht gespeicherte Änderungen.</p>
          ) : null}
          <Button type="submit" tone="primary" wide disabled={working || !unsaved}>
            Speichern
          </Button>
        </div>
      ) : null}

      {children ? children({ unsaved }) : null}
    </form>
  )
}

/** A protocol filled in on a version of OpenGewerk newer than this one. */
export function UnknownVersion() {
  return (
    <p className="text-body">
      Dieses Formular ist in einer Fassung ausgefüllt, die diese Fassung von OpenGewerk nicht kennt.
      Nach einem Update ist es wieder lesbar.
    </p>
  )
}

/**
 * What is still missing before the tester signs, the signature itself left
 * out: the sentences to show, empty when it can be signed.
 */
export function missingBeforeSigning(
  record: RecordState,
  appliance: ApplianceFacts | null = null,
): readonly string[] {
  const definition = definitionOf(record)

  if (!definition) {
    return []
  }

  // Every signature is given in the step of signing, the operator's with the
  // business's (#304), so none of them is missing before it.
  const beforeSigning: FormDefinition = {
    ...definition,
    sections: definition.sections.map((section) => ({
      ...section,
      fields: section.fields.map((field) =>
        field.kind === 'signature' ? { ...field, required: false } : field,
      ),
    })),
  }

  // An answer an earlier version let stand, and the server refuses with the signatures on it (#1363).
  const refused = formRecordProblem(protocolRegistry, {
    definitionKey: definition.key,
    definitionVersion: definition.version,
    status: 'draft',
    values: record['values'],
  })

  return [
    // The day goes out with the signature as well, and may stand there by half from before.
    ...(isCalendarDay(record['performedOn']) ? [] : [noDayOfProtocol]),
    ...(refused === null ? [] : [refused]),
    // What a field asks of the appliance (#1023) is asked of the one it is signed with.
    ...sealProblems(beforeSigning, valuesOf(record), {
      seal: false,
      subject: appliance as Readonly<Record<string, unknown>> | null,
    }),
  ]
}

/** The address of a protocol on paper. */
export function protocolPdfAddress(recordId: string): string {
  return `/form-records/${encodeURIComponent(recordId)}/pdf`
}

/**
 * The way to the protocol on paper, and the sentence when it cannot help.
 * The server prints it out of what it holds: without a connection there is
 * nothing to print from, and with the protocol still in the outbox the page
 * would show an older state, or none.
 */
export function ProtocolPdfLink({ recordId }: { readonly recordId: string }) {
  const client = useSync()
  const entry = useEntry()
  const { online } = useSyncStatus()
  const reason = !online
    ? 'Das PDF druckt der Server, dafür braucht es Verbindung.'
    : client.isPending('form_records', recordId)
      ? 'Das PDF gibt es, sobald das Protokoll übertragen ist.'
      : null

  // In the office a button of the head with an eye, as the board draws it;
  // the reason it cannot help is in its title there, a line under it would
  // push the head apart.
  if (entry === 'office') {
    return reason ? (
      <Button icon={Eye} disabled title={reason}>
        Als PDF
      </Button>
    ) : (
      <a
        href={protocolPdfAddress(recordId)}
        target="_blank"
        rel="noopener noreferrer"
        className="inline-flex h-control min-h-tap items-center justify-center gap-[7px] rounded-control border border-control bg-surface px-[14px] text-body text-ink no-underline lg:whitespace-nowrap"
      >
        <Eye size={15} strokeWidth={2.3} aria-hidden="true" />
        Als PDF
      </a>
    )
  }

  if (reason) {
    return (
      <span className="inline-flex flex-col gap-1">
        <Button disabled title={reason}>
          Als PDF
        </Button>
        <span className="text-table text-ink-muted">{reason}</span>
      </span>
    )
  }

  return (
    <a
      href={protocolPdfAddress(recordId)}
      target="_blank"
      rel="noopener noreferrer"
      className="inline-flex items-center justify-center h-control min-h-tap px-4 rounded-control text-body font-semibold bg-surface text-ink border border-line-strong"
    >
      Als PDF
    </a>
  )
}
