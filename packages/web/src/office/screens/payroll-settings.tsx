import {
  type PayrollKind,
  payrollKindLabel,
  payrollKinds,
  type PayrollProgram,
  payrollProgramLabel,
  payrollPrograms,
  type PayrollSettings,
  payrollSettingsProblem,
  type WageTypes,
} from '@opengewerk/domain'
import { Button, Field, Panel, SelectField } from '@opengewerk/platform-web'
import { AsRead, SettingsPage, SettingsText } from '@opengewerk/platform-web/office'
import { readAnew, useSaidOf } from '@opengewerk/platform-web/session'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Check } from 'lucide-react'
import { type FormEvent, useState } from 'react'

import { useMay } from '../../app/queries.js'
import { sentenceOf } from '../../app/sentence-of.js'
import {
  payrollKey,
  type PayrollSetup,
  payrollSetup,
  savePayrollPerson,
  savePayrollSettings,
} from '../../session/payroll.js'
import { wagesKey } from '../../session/wages.js'

/**
 * What the payroll program knows the business and its people by (#348): the
 * program, the numbers of the tax firm, the number of each kind of pay there
 * and that of each person. Board "Einstellungen, Lohnabrechnung".
 */

/** A whole number as typed: nothing is null, and what is none is not a number. */
function numberOf(text: string): number | null {
  const typed = text.trim()

  return typed === '' ? null : /^\d{1,9}$/.test(typed) ? Number(typed) : Number.NaN
}

const shown = (value: number | null | undefined) =>
  value === null || value === undefined ? '' : String(value)

/**
 * A field as it stands: what the server has now, unless something else was
 * typed than it had. By the number, so that 01001 is the 1001 it was saved as.
 */
const takenOver =
  (before: number | null | undefined, now: number | null | undefined) => (typed: string) =>
    numberOf(typed) === (before ?? null) ? shown(now) : typed

const setupKey = [...payrollKey, 'setup'] as const

/** Whether what was read is what was sent, whatever order the kinds of pay came in. */
function sameSettings(read: PayrollSettings | null | undefined, sent: PayrollSettings): boolean {
  return (
    read?.program === sent.program &&
    read.adviserNumber === sent.adviserNumber &&
    read.clientNumber === sent.clientNumber &&
    payrollKinds.every((kind) => read.wageTypes[kind] === sent.wageTypes[kind])
  )
}

function Said({ problem, saved }: { readonly problem: string | null; readonly saved: boolean }) {
  return problem !== null ? (
    <p role="alert" className="m-0 text-[13px] font-semibold text-conflict">
      {problem}
    </p>
  ) : saved ? (
    <p role="status" className="m-0 text-[13px] text-done">
      Gespeichert.
    </p>
  ) : null
}

function ProgramForm({ setup }: { readonly setup: PayrollSetup }) {
  const queries = useQueryClient()
  const mayWrite = useMay('settings.write')
  const [program, setProgram] = useState<PayrollProgram>(setup.settings?.program ?? 'lodas')
  const [adviser, setAdviser] = useState(shown(setup.settings?.adviserNumber))
  const [client, setClient] = useState(shown(setup.settings?.clientNumber))
  // What the server keeps, also while the answer with it is still on its way.
  const [kept, setKept] = useState<PayrollSettings | null>(setup.settings)
  const [types, setTypes] = useState<Readonly<Partial<Record<PayrollKind, string>>>>(() =>
    Object.fromEntries(payrollKinds.map((kind) => [kind, shown(setup.settings?.wageTypes[kind])])),
  )
  const [problem, setProblem] = useState<string | null>(null)
  const [saved, say, settled] = useSaidOf<true>(String(setup.settingsVersion))
  const [busy, setBusy] = useState(false)
  const [read, setRead] = useState(setup.settingsVersion)

  // Somebody else saved meanwhile: what was not changed here is shown as it is now. By the
  // writing and not by what it says, for what was taken back says the same as before.
  // Not before the answer to what is being saved, which says what the fields began with.
  if (read !== setup.settingsVersion && !busy) {
    const now = setup.settings

    setRead(setup.settingsVersion)
    setKept(now)
    setProgram((was) => (was === (kept?.program ?? 'lodas') ? (now?.program ?? 'lodas') : was))
    setAdviser(takenOver(kept?.adviserNumber, now?.adviserNumber))
    setClient(takenOver(kept?.clientNumber, now?.clientNumber))
    setTypes((was) =>
      Object.fromEntries(
        payrollKinds.map((kind) => [
          kind,
          takenOver(kept?.wageTypes[kind], now?.wageTypes[kind])(was[kind] ?? ''),
        ]),
      ),
    )
  }

  async function save(event: FormEvent) {
    event.preventDefault()
    say(null)

    const wageTypes: WageTypes = Object.fromEntries(
      payrollKinds.flatMap((kind) => {
        const number = numberOf(types[kind] ?? '')

        return number === null ? [] : [[kind, number]]
      }),
    )
    const values = {
      program,
      // A table goes by neither, and shows neither to put right.
      adviserNumber: program === 'csv' ? (kept?.adviserNumber ?? null) : numberOf(adviser),
      clientNumber: program === 'csv' ? (kept?.clientNumber ?? null) : numberOf(client),
      wageTypes,
    }
    const found = payrollSettingsProblem(values)

    setProblem(found)

    if (found !== null || busy) {
      return
    }

    setBusy(true)

    try {
      await savePayrollSettings(values, setup.settingsVersion)
      setKept(values)
      say(true, 'change')
    } catch (error) {
      setProblem(sentenceOf(error))
    }

    // Refused as well: what somebody else set is shown, and the next try goes
    // by it. Locked until then, for a value typed back meanwhile looks like one
    // nobody touched.
    await readAnew(queries, payrollKey)
    settled(sameSettings(queries.getQueryData<PayrollSetup>(setupKey)?.settings, values))
    setBusy(false)
  }

  const change = (set: (value: string) => void) => (event: { target: { value: string } }) => {
    set(event.target.value)
    setProblem(null)
    say(null)
  }

  return (
    <Panel title="Lohnprogramm" roomy>
      <form noValidate className="flex flex-col gap-4" onSubmit={(event) => void save(event)}>
        <div className="grid gap-3 sm:grid-cols-3">
          <SelectField
            label="Programm"
            disabled={!mayWrite || busy}
            value={program}
            options={payrollPrograms.map((each) => ({
              value: each,
              label: payrollProgramLabel[each],
            }))}
            onChange={(value) => {
              setProgram(value as PayrollProgram)
              setProblem(null)
              say(null)
            }}
          />
          {program === 'csv' ? null : (
            <>
              <Field
                label="Beraternummer"
                numeric
                disabled={!mayWrite || busy}
                value={adviser}
                onChange={change(setAdviser)}
              />
              <Field
                label="Mandantennummer"
                numeric
                disabled={!mayWrite || busy}
                value={client}
                onChange={change(setClient)}
              />
            </>
          )}
        </div>
        <fieldset className="m-0 border-0 p-0">
          <legend className="mb-2 p-0 text-[13px] font-semibold">Lohnarten</legend>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {payrollKinds.map((kind) => (
              <Field
                key={kind}
                label={payrollKindLabel[kind]}
                numeric
                disabled={!mayWrite || busy}
                value={types[kind] ?? ''}
                onChange={change((value) => {
                  setTypes((all) => ({ ...all, [kind]: value }))
                })}
              />
            ))}
          </div>
        </fieldset>
        <Said problem={problem} saved={saved !== null} />
        {mayWrite ? (
          <div>
            <Button type="submit" tone="primary" icon={Check} disabled={busy}>
              Speichern
            </Button>
          </div>
        ) : null}
      </form>
    </Panel>
  )
}

function PersonRow({ person }: { readonly person: PayrollSetup['people'][number] }) {
  const queries = useQueryClient()
  const [number, setNumber] = useState(shown(person.personnelNumber))
  const [salaried, setSalaried] = useState(person.salaried)
  const [atBusiness, setAtBusiness] = useState(person.businessIsFirstWorkplace)
  // What the fields began with, or were saved with last.
  const [kept, setKept] = useState<Parameters<typeof savePayrollPerson>[1]>({
    personnelNumber: person.personnelNumber,
    salaried: person.salaried,
    businessIsFirstWorkplace: person.businessIsFirstWorkplace,
  })
  const [problem, setProblem] = useState<string | null>(null)
  const [saved, say, settled] = useSaidOf<true>(String(person.version))
  const [busy, setBusy] = useState(false)
  const [read, setRead] = useState(person)

  // As in the form above. What was sent and never answered stays as it was typed.
  if (read !== person && !busy) {
    setRead(person)
    setKept({
      personnelNumber: person.personnelNumber,
      salaried: person.salaried,
      businessIsFirstWorkplace: person.businessIsFirstWorkplace,
    })

    if (kept.personnelNumber !== undefined) {
      setNumber(takenOver(kept.personnelNumber, person.personnelNumber))
    }

    setSalaried((was) => (was === kept.salaried ? person.salaried : was))
    setAtBusiness((was) =>
      was === kept.businessIsFirstWorkplace ? person.businessIsFirstWorkplace : was,
    )
  }

  async function save(event: FormEvent) {
    event.preventDefault()

    const value = numberOf(number)

    if (Number.isNaN(value)) {
      setProblem('Eine Personalnummer ist eine Zahl von 1 bis 99999.')

      return
    }

    const now = { personnelNumber: value, salaried, businessIsFirstWorkplace: atBusiness }
    // Only what was changed here, so that nothing somebody else set meanwhile is set back.
    const changed = {
      ...(now.personnelNumber !== kept.personnelNumber && { personnelNumber: value }),
      ...(now.salaried !== kept.salaried && { salaried }),
      ...(now.businessIsFirstWorkplace !== kept.businessIsFirstWorkplace && {
        businessIsFirstWorkplace: atBusiness,
      }),
    }

    setProblem(null)

    if (Object.keys(changed).length === 0) {
      say(true)

      return
    }

    setBusy(true)

    try {
      await savePayrollPerson(person.personId, changed, person.version)
      setKept(now)
      say(true, 'change')
    } catch (error) {
      // An answer that got lost says nothing of what the server has now: these are sent again.
      setKept((was) =>
        Object.fromEntries(Object.entries(was).filter(([name]) => !Object.hasOwn(changed, name))),
      )
      setProblem(sentenceOf(error))
    }

    // The first place of work changes the days away of the month as well.
    await readAnew(queries, payrollKey, wagesKey)

    const read = queries
      .getQueryData<PayrollSetup>(setupKey)
      ?.people.find(({ personId }) => personId === person.personId)

    settled(
      read?.personnelNumber === now.personnelNumber &&
        read.salaried === now.salaried &&
        read.businessIsFirstWorkplace === now.businessIsFirstWorkplace,
    )
    setBusy(false)
  }

  return (
    <li className="border-t border-row py-2.5 first:border-t-0 first:pt-0 last:pb-0">
      <form
        noValidate
        aria-label={person.name}
        className="flex flex-wrap items-end gap-x-4 gap-y-2"
        onSubmit={(event) => void save(event)}
      >
        <p className="m-0 w-full text-[14px] font-semibold sm:w-[180px] sm:self-center">
          {person.name}
        </p>
        <div className="w-[130px]">
          <Field
            label="Personalnummer"
            numeric
            disabled={busy}
            value={number}
            onChange={(event) => {
              setNumber(event.target.value)
              setProblem(null)
              say(null)
            }}
          />
        </div>
        <label className="flex min-h-control items-center gap-2 text-[14px]">
          <input
            type="checkbox"
            className="size-4 accent-copper-solid"
            checked={salaried}
            disabled={busy}
            onChange={(event) => {
              setSalaried(event.target.checked)
              setProblem(null)
              say(null)
            }}
          />
          Gehalt statt Stundenlohn
        </label>
        <label className="flex min-h-control items-center gap-2 text-[14px]">
          <input
            type="checkbox"
            className="size-4 accent-copper-solid"
            checked={atBusiness}
            disabled={busy}
            onChange={(event) => {
              setAtBusiness(event.target.checked)
              setProblem(null)
              say(null)
            }}
          />
          Erste Tätigkeitsstätte ist der Betrieb
        </label>
        <Button type="submit" disabled={busy}>
          Speichern
        </Button>
        <Said problem={problem} saved={saved !== null} />
      </form>
    </li>
  )
}

export function PayrollSettingsScreen() {
  const asked = useQuery({ queryKey: setupKey, queryFn: payrollSetup })

  return (
    <SettingsPage
      active="lohnabrechnung"
      title="Lohnabrechnung"
      sub="Wie das Lohnprogramm den Betrieb und seine Mitarbeiter kennt."
    >
      <SettingsText>
        Die Nummern nennt die Steuerkanzlei oder das Lohnbüro. Eine Lohnart braucht nur, was im
        Betrieb vorkommt. Übergeben wird jeder Monat unter „Lohnvorbereitung“.
      </SettingsText>
      <AsRead asked={asked} otherwise={sentenceOf(asked.error)}>
        {(setup) => (
          <>
            <ProgramForm setup={setup} />
            {setup.people.length === 0 ? null : (
              <Panel title="Mitarbeiter" roomy>
                <ul className="m-0 flex list-none flex-col p-0">
                  {setup.people.map((person) => (
                    <PersonRow key={person.personId} person={person} />
                  ))}
                </ul>
              </Panel>
            )}
          </>
        )}
      </AsRead>
    </SettingsPage>
  )
}
