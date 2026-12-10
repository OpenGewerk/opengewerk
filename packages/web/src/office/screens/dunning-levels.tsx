import { Button, Field, Panel } from '@opengewerk/platform-web'
import { centsAsInput, parseEuros } from '@opengewerk/platform-web/format'
import { SettingsPage, SettingsText } from '@opengewerk/platform-web/office'
import { RequestRefused } from '@opengewerk/platform-web/sync'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Check, Plus } from 'lucide-react'
import { useState } from 'react'

import { useMay } from '../../app/queries.js'
import { type DunningLevel, dunningLevels, saveDunningLevels } from '../../session/dunning.js'

const levelsKey = ['dunning', 'levels'] as const

function saidWhy(error: unknown, otherwise: string): string {
  return error instanceof RequestRefused && error.message ? error.message : otherwise
}

/** A level as the form holds it: text as typed. */
interface Typed {
  readonly key: string
  readonly name: string
  readonly afterDays: string
  readonly termDays: string
  readonly feeConsumer: string
  readonly feeBusiness: string
}

function typedOf(level: DunningLevel): Typed {
  return {
    key: String(level.position),
    name: level.name,
    afterDays: String(level.afterDays),
    termDays: String(level.termDays),
    feeConsumer: centsAsInput(level.feeConsumerCents),
    feeBusiness: centsAsInput(level.feeBusinessCents),
  }
}

function wholeDays(text: string): number | null {
  return /^\d+$/u.test(text.trim()) ? Number(text.trim()) : null
}

/** The levels to save, or the sentence why they cannot be. */
function levelsOf(typed: readonly Typed[]): readonly Omit<DunningLevel, 'position'>[] | string {
  const levels: Omit<DunningLevel, 'position'>[] = []

  for (const [index, each] of typed.entries()) {
    const position = String(index + 1)
    const afterDays = wholeDays(each.afterDays)
    const termDays = wholeDays(each.termDays)
    const feeConsumerCents = each.feeConsumer.trim() === '' ? 0 : parseEuros(each.feeConsumer)
    const feeBusinessCents = each.feeBusiness.trim() === '' ? 0 : parseEuros(each.feeBusiness)

    if (each.name.trim() === '') {
      return `Stufe ${position} braucht einen Namen.`
    }

    if (afterDays === null || afterDays > 365) {
      return `Stufe ${position}: Der Abstand ist eine Zahl von Tagen bis 365.`
    }

    if (termDays === null || termDays < 1 || termDays > 365) {
      return `Stufe ${position}: Die neue Frist ist eine Zahl von Tagen zwischen 1 und 365.`
    }

    if (
      feeConsumerCents === null ||
      feeBusinessCents === null ||
      !Number.isInteger(feeConsumerCents) ||
      !Number.isInteger(feeBusinessCents) ||
      feeConsumerCents < 0 ||
      feeBusinessCents < 0
    ) {
      return `Stufe ${position}: Eine Gebühr ist ein Betrag in Euro und Cent, null oder mehr.`
    }

    levels.push({ name: each.name.trim(), afterDays, termDays, feeConsumerCents, feeBusinessCents })
  }

  return levels.length === 0 ? 'Es braucht mindestens eine Mahnstufe.' : levels
}

/**
 * The Mahnwesen in the settings (#328), as the board "Mahnwesen" has it: the
 * levels with when each is due, the new term and the fee towards a consumer
 * and towards a business, and what the law sets beside them.
 */
export function DunningLevelsScreen() {
  const levels = useQuery({ queryKey: levelsKey, queryFn: () => dunningLevels() })
  const mayWrite = useMay('settings.write')

  return (
    <SettingsPage active="mahnwesen" title="Mahnwesen" sub="Mahnstufen, Fristen und Gebühren.">
      {levels.isPending ? (
        <SettingsText muted>Wird geladen.</SettingsText>
      ) : levels.isError ? (
        <SettingsText muted>{saidWhy(levels.error, 'Die Mahnstufen kamen nicht an.')}</SettingsText>
      ) : (
        <LevelsForm
          // Drawn anew from what the server answers after a save.
          key={JSON.stringify(levels.data)}
          levels={levels.data}
          mayWrite={mayWrite}
        />
      )}
      <Panel title="Was das Gesetz vorgibt" roomy>
        <SettingsText>
          Im Verzug ist eine Rechnung ab dem Zugang der ersten Mahnung, ohne Mahnung 30 Tage nach
          Fälligkeit und Zugang der Rechnung (§ 286 BGB). Gegenüber Verbrauchern gelten die 30 Tage
          nur, weil ihre Rechnungen darauf hinweisen. Ab dann laufen Zinsen: 5 Prozentpunkte über
          dem Basiszinssatz gegenüber Verbrauchern, 9 gegenüber Unternehmen, dazu gegenüber
          Unternehmen einmal je Forderung die Pauschale von 40 € (§ 288 BGB). Zinssätze und
          Pauschale kommen aus den Regeln und ändern sich mit dem Basiszinssatz.
        </SettingsText>
        <SettingsText muted>
          Eine Mahngebühr gegenüber Verbrauchern darf nicht höher sein als der Schaden, der
          gewöhnlich entsteht (§ 309 Nr. 5 BGB), etwa Porto und Papier.
        </SettingsText>
      </Panel>
      <Panel title="Wer gemahnt wird" roomy>
        <SettingsText>
          Jeder Kunde wird so gemahnt, wie es in seiner Akte steht: vorgeschlagen und von Hand
          angelegt, automatisch oder gar nicht. Automatisch schreibt OpenGewerk jede fällige Mahnung
          selbst fest und schickt sie per E-Mail, sofern der Kunde eine Adresse hat. Eine Rechnung,
          über die gestritten wird, bekommt eine Mahnsperre und erscheint in keinem Vorschlag.
        </SettingsText>
      </Panel>
    </SettingsPage>
  )
}

function LevelsForm({
  levels,
  mayWrite,
}: {
  readonly levels: readonly DunningLevel[]
  readonly mayWrite: boolean
}) {
  const queries = useQueryClient()
  const [typed, setTyped] = useState<readonly Typed[]>(() => levels.map(typedOf))
  const [trouble, setTrouble] = useState<string | null>(null)
  const [saved, setSaved] = useState(false)
  const save = useMutation({
    mutationFn: (toSave: readonly Omit<DunningLevel, 'position'>[]) => saveDunningLevels(toSave),
    onSuccess: () => {
      setTrouble(null)
      setSaved(true)
      void queries.invalidateQueries({ queryKey: levelsKey })
    },
    onError: (error) => {
      setSaved(false)
      setTrouble(saidWhy(error, 'Die Mahnstufen ließen sich nicht speichern.'))
    },
  })

  function change(index: number, field: keyof Omit<Typed, 'key'>, value: string) {
    setSaved(false)
    setTyped((before) =>
      before.map((each, at) => (at === index ? { ...each, [field]: value } : each)),
    )
  }

  return (
    <Panel
      title="Mahnstufen"
      roomy
      action={
        mayWrite && typed.length < 10 ? (
          <Button
            size="small"
            icon={Plus}
            disabled={save.isPending}
            onClick={() => {
              setSaved(false)
              setTyped((before) => [
                ...before,
                {
                  key: `neu-${String(Date.now())}`,
                  name: '',
                  afterDays: '14',
                  termDays: '7',
                  feeConsumer: '',
                  feeBusiness: '',
                },
              ])
            }}
          >
            Stufe hinzufügen
          </Button>
        ) : null
      }
    >
      <form
        onSubmit={(event) => {
          event.preventDefault()

          const read = levelsOf(typed)

          if (typeof read === 'string') {
            setTrouble(read)

            return
          }

          save.mutate(read)
        }}
      >
        {/* Held while a save runs: the answer draws the levels anew, and what
            was typed meanwhile would be gone. */}
        <fieldset
          disabled={save.isPending}
          className="m-0 flex min-w-0 flex-col gap-4 border-0 p-0"
        >
          {typed.map((each, index) => (
            <fieldset
              key={each.key}
              className="grid gap-3 border-b border-line pb-4 sm:grid-cols-[1fr_120px_110px_130px_130px_auto]"
            >
              <legend className="sr-only">{`Stufe ${String(index + 1)}`}</legend>
              <Field
                label={index === 0 ? 'Stufe' : `Stufe ${String(index + 1)}`}
                name={`name-${String(index)}`}
                value={each.name}
                maxLength={60}
                disabled={!mayWrite}
                onChange={(event) => {
                  change(index, 'name', event.target.value)
                }}
              />
              <Field
                label={index === 0 ? 'Tage nach Fälligkeit' : 'Tage nach der vorigen'}
                name={`after-${String(index)}`}
                inputMode="numeric"
                value={each.afterDays}
                disabled={!mayWrite}
                onChange={(event) => {
                  change(index, 'afterDays', event.target.value)
                }}
              />
              <Field
                label="Neue Frist in Tagen"
                name={`term-${String(index)}`}
                inputMode="numeric"
                value={each.termDays}
                disabled={!mayWrite}
                onChange={(event) => {
                  change(index, 'termDays', event.target.value)
                }}
              />
              <Field
                label="Gebühr Verbraucher"
                name={`consumer-${String(index)}`}
                inputMode="decimal"
                value={each.feeConsumer}
                placeholder="0,00"
                disabled={!mayWrite}
                onChange={(event) => {
                  change(index, 'feeConsumer', event.target.value)
                }}
              />
              <Field
                label="Gebühr Unternehmen"
                name={`business-${String(index)}`}
                inputMode="decimal"
                value={each.feeBusiness}
                placeholder="0,00"
                disabled={!mayWrite}
                onChange={(event) => {
                  change(index, 'feeBusiness', event.target.value)
                }}
              />
              {mayWrite && typed.length > 1 ? (
                <div className="flex items-end">
                  <Button
                    size="small"
                    aria-label={`Stufe ${String(index + 1)} entfernen`}
                    onClick={() => {
                      setSaved(false)
                      setTyped((before) => before.filter((_, at) => at !== index))
                    }}
                  >
                    Entfernen
                  </Button>
                </div>
              ) : null}
            </fieldset>
          ))}
          {trouble ? (
            <p role="alert" className="text-[13px] font-semibold text-conflict">
              {trouble}
            </p>
          ) : null}
          {mayWrite ? (
            <div className="flex items-center gap-2">
              <Button tone="primary" icon={Check} type="submit" disabled={save.isPending}>
                Speichern
              </Button>
              {saved ? <span className="text-[13px] text-done">Gespeichert.</span> : null}
            </div>
          ) : null}
        </fieldset>
      </form>
    </Panel>
  )
}
