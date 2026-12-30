import {
  type FederalState,
  type IsoDate,
  nationwide,
  type RecordState,
  ruleScopeNames,
} from '@opengewerk/domain'
import {
  quoteIsForPv,
  type SolarTrigger,
  solarDutiesFor,
  solarDutiesOf,
  solarDutyFacts,
  solarOccasions,
  solarTriggerLabels,
  solarUseLabel,
  type StateLawSolar,
} from '@opengewerk/domain/state-duty'
import { Panel, PanelLabel, SelectField, Status } from '@opengewerk/platform-web'
import { date } from '@opengewerk/platform-web/format'
import { maybeText, text, useRecord, useRelated } from '@opengewerk/platform-web/sync'
import { useState } from 'react'
import { vatRateOf } from '../../app/labels.js'
import { siteLaw } from './state-duties.js'

/**
 * The hint at the solar duty in a quote for a PV system (#1295, board
 * "Angebot mit der Karte Solarpflicht"): the office picks the occasion, the
 * card names what the law of the site's state asks for it. It is information
 * for the talk with the customer; whether the duty holds, the business
 * decides, and nothing is stored.
 */

export interface SolarDuty {
  /** Null where the site's postal code does not tell the state. */
  readonly state: FederalState | null
  readonly duties: readonly StateLawSolar[]
}

function living(record: RecordState | null): RecordState | null {
  return record === null || record['deletedAt'] != null ? null : record
}

/**
 * What the card of a document needs, or null where it has none: a quote for
 * a PV system at a site in Germany. The site is the quote's own, else the one of its
 * installation or its job.
 */
export function useSolarDuty(document: RecordState): SolarDuty | null {
  const installationId = maybeText(document, 'installationId')
  // Null for one this device does not know and for a removed one, which the
  // client hands out no more: either way nobody can tell what the quote is
  // for, and it gets no card (below).
  const installation = useRecord('installations', installationId ?? undefined)
  const job = living(useRecord('jobs', maybeText(document, 'jobId') ?? undefined))
  const site = living(
    useRecord(
      'sites',
      maybeText(document, 'siteId') ??
        (installation ? maybeText(installation, 'siteId') : null) ??
        (job ? maybeText(job, 'siteId') : null) ??
        undefined,
    ),
  )
  // The lines of the document, without the removed ones, which no list hands out.
  const rates = useRelated('document_lines', 'documentId', String(document['id'])).map(vatRateOf)

  // The law of the German states holds for a site in Germany alone. A quote
  // whose installation is unknown or removed is not one without an
  // installation, so its lines at the zero rate do not stand in for it.
  if (
    (installationId !== null && installation === null) ||
    site === null ||
    (maybeText(site, 'country') ?? 'DE') !== 'DE' ||
    !quoteIsForPv(
      text(document, 'kind') as Parameters<typeof quoteIsForPv>[0],
      installation ? maybeText(installation, 'kind') : null,
      rates,
    )
  ) {
    return null
  }

  const { state } = siteLaw(site)

  return {
    state: state?.state ?? null,
    duties:
      state === null ? [] : solarDutiesOf(state.state, text(document, 'documentDate') as IsoDate),
  }
}

function DutyEntry({ duty }: { readonly duty: StateLawSolar }) {
  // A version that only changed how much is asked for does not begin the duty.
  const since = date(duty.dutySince ?? duty.validFrom)
  const extent =
    duty.dutySince === undefined ? '' : `, in diesem Umfang ab dem ${date(duty.validFrom)}`

  return (
    <div className="flex flex-col gap-1 rounded-[4px] bg-surface-sunken px-3 py-2.5 text-[13px] leading-[1.45]">
      <div className="flex flex-wrap items-center gap-2">
        <b className="text-[14px]">{solarUseLabel(duty.trigger, duty.use)}</b>
        {duty.binding ? (
          <Status tone="waiting">Pflicht</Status>
        ) : (
          <Status tone="neutral">Soll</Status>
        )}
        {duty.state === nationwide ? <Status tone="neutral">Bundesrecht</Status> : null}
      </div>
      <div>
        {duty.validUntil === null
          ? `Gilt ab dem ${since}${extent}.`
          : `Gilt vom ${since} bis zum ${date(duty.validUntil)}${extent}.`}
      </div>
      {solarDutyFacts(duty).map((fact) => (
        <div key={fact}>{fact}</div>
      ))}
      <div className="text-[12px] text-ink-faint">{duty.source}</div>
      {duty.note ? (
        <details className="mt-0.5">
          <summary className="cursor-pointer text-ink-muted">Was das Gesetz noch sagt</summary>
          <p className="m-0 mt-1.5">{duty.note}</p>
        </details>
      ) : null}
    </div>
  )
}

export function SolarDutyCard({ duty }: { readonly duty: SolarDuty }) {
  const [occasion, setOccasion] = useState('')
  const stateName = duty.state === null ? null : ruleScopeNames[duty.state]
  const occasions = solarOccasions(duty.duties)
  const chosen = occasions.find((one) => one === occasion) ?? null
  const shown = chosen === null ? [] : solarDutiesFor(duty.duties, chosen)

  return (
    <Panel>
      <PanelLabel>
        {stateName === null ? 'Solarpflicht' : `Solarpflicht in ${stateName}`}
      </PanelLabel>
      {stateName === null ? (
        <p className="m-0 mt-2 text-[13px] leading-[1.45] text-ink-muted">
          Die Solarpflicht richtet sich nach dem Land des Objekts, und das sagt seine Postleitzahl
          nicht. Am Objekt lässt sich das Land eintragen.
        </p>
      ) : (
        <div className="mt-2 flex flex-col gap-2.5">
          <SelectField
            label="Anlass"
            value={occasion}
            options={[
              { value: '', label: 'Anlass wählen' },
              ...occasions.map((one: SolarTrigger) => ({
                value: one,
                label: solarTriggerLabels[one],
              })),
            ]}
            hint={`Nur, wofür das Recht von ${stateName} oder des Bundes eine Pflicht kennt.`}
            onChange={setOccasion}
          />
          {chosen === null ? (
            <p className="m-0 text-[13px] leading-[1.45] text-ink-muted">
              Wählt das Büro einen Anlass, steht hier, was das Gesetz dafür verlangt.
            </p>
          ) : (
            // A state can have two versions of one duty, one after the other,
            // and the key of an entry is only unique within a version.
            shown.map((one) => <DutyEntry key={`${one.key}:${one.validFrom}`} duty={one} />)
          )}
          <p className="m-0 text-[12px] leading-[1.45] text-ink-faint">
            Ein Hinweis fürs Gespräch mit dem Kunden. Ob die Pflicht greift, entscheidet der
            Betrieb.
            {shown.some((one) => !one.reviewed)
              ? ' Mindestens eine Angabe hier ist an der amtlichen Quelle gelesen, eine Frage dazu ist aber noch offen.'
              : ''}
          </p>
        </div>
      )}
    </Panel>
  )
}
