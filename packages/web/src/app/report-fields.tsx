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
import { useMemo, useState } from 'react'

import { mergedAnswers, same } from './merged-answers.js'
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
  const [drawn, setDrawn] = useState<Readonly<Record<string, number>>>({})
  const [told, setTold] = useState<readonly string[]>([])
  const [trouble, setTrouble] = useState<string | null>(null)

  // The fields travel as one text. Saved the way they stood when the screen
  // opened, they would take back what somebody else entered since (#1369):
  // that is taken up here, and what is being typed stays.
  if (definition && base !== saved) {
    const { values, clashes } = mergedAnswers(definition, draft, readFormValues(base) ?? {}, theirs)

    const fresh = reportFieldsOf(definition).filter(
      (field) => !same(values[field.key], draft[field.key]),
    )

    setBase(saved)
    setDraft(values)
    // An input keeps what was typed into it: one with a new value is drawn afresh.
    setDrawn((times) => ({
      ...times,
      ...Object.fromEntries(fresh.map((field) => [field.key, (times[field.key] ?? 0) + 1])),
    }))

    if (clashes.length > 0) {
      setTold(clashes.map((clash) => clashText(clash, [])))
    }
  }

  const fields = reportFieldsOf(definition)

  if (!definition || fields.length === 0) {
    return null
  }

  const shown = definition

  async function save(values: FormValues) {
    if (formValuesText(values) === saved) {
      return
    }

    const problem = valuesProblem(shown, values)

    if (problem !== null) {
      setTrouble(problem)

      return
    }

    setTrouble(null)

    const result = await client.update('documents', String(report['id']), {
      fieldsVersion: shown.version,
      fieldValues: formValuesText(values),
    })

    if (result.outcome === 'refused') {
      setTrouble(refusalFor(result))
    }
  }

  return (
    <Panel title="Angaben">
      <div
        className="flex flex-col gap-3"
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
            void save(draft)
          }
        }}
      >
        {fields.map((field) => (
          <FieldInput
            key={`${field.key} ${String(drawn[field.key] ?? 0)}`}
            field={field}
            value={draft[field.key] as FieldValue | undefined}
            circuit={null}
            performedOn=""
            photos={[]}
            placesOfField
            onChange={(value) => {
              const next: Record<string, FieldValue> = { ...(draft as Record<string, FieldValue>) }

              // What was told was about what is saved by now.
              if (formValuesText(draft) === saved) {
                setTold([])
              }

              if (value === undefined) {
                delete next[field.key]
              } else {
                next[field.key] = value
              }

              setDraft(next)

              if (savedAtOnce(field)) {
                void save(next)
              }
            }}
          />
        ))}
        {told.length > 0 ? (
          <p role="status" className="text-[16px]">
            {`Inzwischen war anders eingetragen: ${told.join('; ')}. Es gilt, was hier steht.`}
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
