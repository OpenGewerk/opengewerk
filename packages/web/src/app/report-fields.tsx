import {
  type BlockField,
  type FieldValue,
  formValuesText,
  type FormDefinition,
  type FormValues,
  readFormDefinition,
  readFormValues,
  type RecordState,
  reportDefinitionKey,
  type ReportFieldContent,
  reportFieldLines,
  reportFieldsOf,
  valuesProblem,
} from '@opengewerk/domain'
import { Panel } from '@opengewerk/platform-web'
import { refusalFor, useRecords, useSync } from '@opengewerk/platform-web/sync'
import { useLayoutEffect, useMemo, useRef, useState } from 'react'

import { type Clash, mergedAnswers } from './merged-answers.js'
import { clashText, FieldInput } from './protocols.js'

/**
 * The fields a business gives its reports (#78) on both entries: filled in
 * on site, read by the customer before signing, shown in the office.
 *
 * The versions come through the sync, since a report is written without a
 * network. A report is filled in and shown in the version it was started
 * with; one that has none yet gets the newest when its fields are first
 * saved, and keeps it from then on.
 */

/** Every version of the business's report fields among these records, by version. */
export function reportDefinitionsIn(
  records: readonly RecordState[],
): ReadonlyMap<number, FormDefinition> {
  return new Map(
    records.flatMap((record) => {
      const version = record['definitionVersion']
      const definition = readFormDefinition(record['definition'])

      return record['key'] === reportDefinitionKey && typeof version === 'number' && definition
        ? [[version, definition] as const]
        : []
    }),
  )
}

/** Those this device holds. */
export function useReportDefinitions(): ReadonlyMap<number, FormDefinition> {
  const records = useRecords('form_definitions')

  return useMemo(() => reportDefinitionsIn(records), [records])
}

/** The version a report shows its fields in: its own, or the newest while it has none. */
export function reportDefinitionFor(
  report: RecordState,
  definitions: ReadonlyMap<number, FormDefinition>,
): FormDefinition | null {
  const version = report['fieldsVersion']

  if (typeof version === 'number') {
    return definitions.get(version) ?? null
  }

  return definitions.get(Math.max(0, ...definitions.keys())) ?? null
}

/** The values a report carries, as the form holds them. */
function valuesOfReport(report: RecordState): FormValues {
  return readFormValues(report['fieldValues']) ?? {}
}

/**
 * The fields of a report as the customer reads them before signing and the
 * office sees them: label and text, in the version the report was filled in,
 * the empty ones left out.
 */
export function useReportFieldLines(report: RecordState): readonly ReportFieldContent[] {
  const definitions = useReportDefinitions()
  const version = report['fieldsVersion']

  return reportFieldLines(
    typeof version === 'number' ? (definitions.get(version) ?? null) : null,
    valuesOfReport(report),
  )
}

/**
 * The fields as a list of label and text, `kv()` of the site boards: the
 * label in small capitals over its text.
 */
export function ReportFieldList({ lines }: { readonly lines: readonly ReportFieldContent[] }) {
  return (
    <dl className="flex flex-col gap-2.5">
      {lines.map((line) => (
        <div key={line.label}>
          <dt className="font-condensed text-[13px] font-semibold tracking-[1.1px] text-ink-faint uppercase">
            {line.label}
          </dt>
          <dd className="mt-0.5 text-[17px] leading-[1.4] whitespace-pre-line [overflow-wrap:anywhere]">
            {line.text}
          </dd>
        </div>
      ))}
    </dl>
  )
}

/** The fields of a report in their card on site, or nothing for a report without them. */
export function ReportFieldsText({ report }: { readonly report: RecordState }) {
  const lines = useReportFieldLines(report)

  return lines.length === 0 ? null : (
    <Panel title="Angaben">
      <ReportFieldList lines={lines} />
    </Panel>
  )
}

/** Whether a field is a choice, saved the moment it is made rather than when the focus moves on. */
function savedAtOnce(field: BlockField): boolean {
  return field.kind === 'choice' || field.kind === 'yes_no'
}

/**
 * The fields of a report being written on site, in their card, or nothing
 * while the business has none. A choice is saved the moment it is made, text
 * and figures when the focus leaves the fields: somebody who moves on to the
 * hours or hands the device to the customer has nothing to remember, and a
 * report has only a handful of them.
 */
export function ReportFieldsForm({ report }: { readonly report: RecordState }) {
  const client = useSync()
  const definitions = useReportDefinitions()
  const definition = reportDefinitionFor(report, definitions)
  const theirs = valuesOfReport(report)
  const saved = formValuesText(theirs)
  const [draft, setDraft] = useState<FormValues>(theirs)
  const [base, setBase] = useState(saved)
  // The save on its way, with the answers the next one goes on from.
  const lastSave = useRef<Promise<FormValues> | null>(null)
  const [saving, setSaving] = useState(false)
  // The answers the last save was made with, until the draft stands on them.
  const [landed, setLanded] = useState<FormValues | null>(null)
  const [told, setTold] = useState<ReadonlyMap<string, string>>(new Map())
  const [trouble, setTrouble] = useState<string | null>(null)

  // Only once the screen is drawn over the last save: a choice made just before
  // still goes on from that save, and is put together with what came in since.
  useLayoutEffect(() => {
    if (!saving) {
      lastSave.current = null
    }
  }, [saving])

  const tell = (clashes: readonly Clash[]) => {
    if (clashes.length > 0) {
      // Beside what was told of other fields: that is not saved either.
      setTold(
        (before) =>
          new Map([
            ...before,
            ...clashes.map((clash) => [clash.key, clashText(clash, [])] as const),
          ]),
      )
    }
  }

  // The fields travel as one text. Saved the way they stood when the screen
  // opened, they would take back what somebody else entered since (#1369):
  // that is taken up here, and what is being typed stays. Not while a save is
  // on its way: nobody could tell any more what of it was typed here.
  if (definition && !saving && (landed !== null || base !== saved)) {
    const before = landed ?? readFormValues(base) ?? {}
    const { values, clashes } = mergedAnswers(definition, draft, before, theirs)

    setBase(saved)
    setLanded(null)
    setDraft(values)
    tell(clashes)
  }

  const fields = reportFieldsOf(definition)

  if (!definition || fields.length === 0) {
    return null
  }

  const shown = definition

  /**
   * One save after the other. Two choices can be made before the screen shows
   * the first: put together over what it still shows, the second would be a
   * conflict with the person's own.
   */
  function save(answers: FormValues) {
    const before = lastSave.current

    if (before === null && formValuesText(answers) === saved) {
      // What it said was about something that is taken back by now.
      setTrouble(null)

      return
    }

    const next = write(answers, before).catch(() => {
      setTrouble('Auf diesem Gerät ließ sich das nicht speichern. Die Eingaben stehen noch da.')

      return before ?? theirs
    })

    lastSave.current = next
    setSaving(true)
    void next.then((stood) => {
      if (lastSave.current === next) {
        setSaving(false)
        setLanded(stood)
      }
    })
  }

  /** Saves the answers, and says which the next save goes on from. */
  async function write(
    answers: FormValues,
    before: Promise<FormValues> | null,
  ): Promise<FormValues> {
    const from = before ? await before : theirs
    const over = before ? (client.get('documents', String(report['id'])) ?? report) : report
    const stands = valuesOfReport(over)
    const { values, clashes } = before
      ? mergedAnswers(shown, answers, from, stands)
      : { values: answers, clashes: [] }
    const text = formValuesText(values)

    tell(clashes)

    if (text === formValuesText(stands)) {
      // Taken back before the one that failed had said so.
      setTrouble(null)

      return answers
    }

    const problem = valuesProblem(shown, values)

    if (problem !== null) {
      setTrouble(problem)

      return from
    }

    setTrouble(null)

    const result = await client.update(
      'documents',
      String(report['id']),
      { fieldsVersion: shown.version, fieldValues: text },
      undefined,
      // Put together over this. What came in as the focus left is not in it,
      // and is not to be taken back without a word.
      { fieldsVersion: over['fieldsVersion'], fieldValues: over['fieldValues'] },
    )

    if (result.outcome === 'refused') {
      setTrouble(refusalFor(result))

      return from
    }

    return answers
  }

  return (
    <Panel title="Angaben">
      <div
        className="flex flex-col gap-3"
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
            save(draft)
          }
        }}
      >
        {fields.map((field) => (
          <FieldInput
            key={field.key}
            field={field}
            value={draft[field.key] as FieldValue | undefined}
            circuit={null}
            performedOn=""
            photos={[]}
            placesOfField
            onChange={(value) => {
              const next: Record<string, FieldValue> = { ...(draft as Record<string, FieldValue>) }

              if (value === undefined) {
                delete next[field.key]
              } else {
                next[field.key] = value
              }

              // What was told was about what is saved by now, or is taken back.
              if ([draft, next].some((answers) => formValuesText(answers) === saved)) {
                setTold(new Map())
              }

              setDraft(next)

              if (savedAtOnce(field)) {
                save(next)
              }
            }}
          />
        ))}
        {told.size > 0 ? (
          <p role="status" className="text-[16px]">
            {`Inzwischen war anders eingetragen: ${[...told.values()].join('; ')}. Es gilt, was hier steht.`}
          </p>
        ) : null}
        {trouble ? (
          <p role="alert" className="text-[16px] font-semibold text-conflict">
            {trouble}
          </p>
        ) : null}
      </div>
    </Panel>
  )
}
