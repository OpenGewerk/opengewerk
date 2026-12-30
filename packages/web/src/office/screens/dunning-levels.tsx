import { Button, Field, Panel } from '@opengewerk/platform-web'
import { centsAsInput, parseEuros } from '@opengewerk/platform-web/format'
import { AsRead, SettingsPage, SettingsText } from '@opengewerk/platform-web/office'
import {
  readAnew,
  type SaidOf,
  useFollowingDraft,
  useSaidOf,
  useStill,
} from '@opengewerk/platform-web/session'
import { isRefusedForGood, RequestRefused } from '@opengewerk/platform-web/sync'
import { useIsMutating, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Check, Plus } from 'lucide-react'
import { useState } from 'react'

import { useMay } from '../../app/queries.js'
import { type DunningLevel, dunningLevels, saveDunningLevels } from '../../session/dunning.js'

const levelsKey = ['dunning', 'levels'] as const

/** That it was saved, or why it was not. */
interface Said {
  readonly trouble: string | null
}

function saidWhy(error: unknown, otherwise: string): string {
  return error instanceof RequestRefused && error.message ? error.message : otherwise
}

/** The fields of a level as the form holds them: text as typed. */
type LevelField = 'name' | 'afterDays' | 'termDays' | 'feeConsumer'
type Typed = Readonly<Record<LevelField, string>> & { readonly row: string }

type Level = Omit<DunningLevel, 'position'>

/**
 * The levels as a draft of single fields, each named by its row, so that one
 * that somebody else changes meanwhile is followed beside another typed in here.
 */
type Draft = Readonly<Record<string, string>>

const fieldOf = (row: string, field: LevelField | 'place') => `${field}:${row}`
const rowOf = (key: string) => key.slice(key.indexOf(':') + 1)

/** Levels, and the row each of them has in the form. */
interface Rows {
  readonly levels: readonly Level[]
  readonly rows: readonly string[]
}

function draftOf({ levels, rows }: Rows): Draft {
  return Object.fromEntries(
    levels.flatMap((level, index) => {
      const row = rows[index] ?? ''

      return [
        [fieldOf(row, 'place'), String(index)],
        [fieldOf(row, 'name'), level.name],
        [fieldOf(row, 'afterDays'), String(level.afterDays)],
        [fieldOf(row, 'termDays'), String(level.termDays)],
        [fieldOf(row, 'feeConsumer'), centsAsInput(level.feeConsumerCents)],
      ]
    }),
  )
}

const isLevel = (one: Level, other: Level) =>
  one.name === other.name &&
  one.afterDays === other.afterDays &&
  one.termDays === other.termDays &&
  one.feeConsumerCents === other.feeConsumerCents

/** How many of the levels are just the same as this one. */
const timesIn = (levels: readonly Level[], level: Level) =>
  levels.filter((each) => isLevel(each, level)).length

/**
 * The rows of what is read now. The server gives a level no mark of its own, so
 * it goes on in the row of the one it was before: the one that is just the same,
 * or else the only one left of its name. Its place says nothing: a level taken
 * off by somebody else moves the ones after it up, and what was typed for one of
 * them would otherwise stand at the next. Of several just the same it says nothing
 * which one is gone. Any other is new, in a row named by `turn`.
 */
function rowsAfter(before: Rows, levels: readonly Level[], turn: number): Rows {
  const rows: (string | undefined)[] = levels.map(() => undefined)
  const left = new Map(before.rows.map((row, index) => [row, before.levels[index]]))
  const goOn = (index: number, row: string | undefined) => {
    if (row !== undefined) {
      rows[index] = row
      left.delete(row)
    }
  }

  for (const [index, level] of levels.entries()) {
    if (timesIn(before.levels, level) <= timesIn(levels, level)) {
      goOn(index, [...left].find(([, was]) => was !== undefined && isLevel(was, level))?.[0])
    }
  }

  for (const [index, level] of levels.entries()) {
    const alike = [...left].filter(([, was]) => was?.name === level.name)
    const open = levels.filter((each, at) => rows[at] === undefined && each.name === level.name)

    if (rows[index] === undefined && alike.length === 1 && open.length === 1) {
      goOn(index, alike[0]?.[0])
    }
  }

  return { levels, rows: rows.map((row, index) => row ?? `read ${String(turn)}.${String(index)}`) }
}

/**
 * The rows of a draft in their order. One that somebody else has taken off or
 * renamed is gone, also where something was typed in it: a field alone is no level.
 */
function rowsOf(draft: Draft): readonly Typed[] {
  return [...new Set(Object.keys(draft).map(rowOf))]
    .flatMap((row) => {
      const [place, name, afterDays, termDays, feeConsumer] = (
        ['place', 'name', 'afterDays', 'termDays', 'feeConsumer'] as const
      ).map((field) => draft[fieldOf(row, field)])

      return place === undefined ||
        name === undefined ||
        afterDays === undefined ||
        termDays === undefined ||
        feeConsumer === undefined
        ? []
        : [{ place: Number(place), row, name, afterDays, termDays, feeConsumer }]
    })
    .toSorted((one, other) => one.place - other.place)
}

function wholeDays(text: string): number | null {
  return /^\d+$/u.test(text.trim()) ? Number(text.trim()) : null
}

/** The largest fee of a level, as the server allows it (#1262): 1.000 €. */
const largestFeeCents = 100_000

/** Whether what was sent is what stands there. */
function isSame(sent: readonly Level[], stands: readonly Level[]): boolean {
  return (
    sent.length === stands.length &&
    sent.every((each, index) => {
      const there = stands[index]

      return there !== undefined && isLevel(there, each)
    })
  )
}

/** A save whose answer got lost: what was sent, in which rows, and what takes it for kept. */
interface Unsure {
  readonly sent: Rows
  readonly keep: () => void
}

/**
 * Whether what stands there now shows that the save came through: it is written
 * as a whole, so one level that only it brought in or changed is enough, where it
 * stands there just as it was sent, and be it a second one alike. A name alone may
 * be somebody else's, who had the same idea. One that only took a level off shows
 * where all of it stands there as it was sent.
 */
function cameThrough({ sent }: Unsure, before: Rows, stands: readonly Level[]): boolean {
  if (isSame(sent.levels, stands) && !isSame(sent.levels, before.levels)) {
    return true
  }

  return sent.levels.some((level) => {
    const were = timesIn(before.levels, level)

    return timesIn(sent.levels, level) > were && timesIn(stands, level) > were
  })
}

/** How many levels stand on one side alone. */
function apart({ sent }: Unsure, stands: readonly Level[]): number {
  // Each of them answers for one of the other side: two alike are two.
  const left = [...stands]
  const alone = sent.levels.filter((level) => {
    const at = left.findIndex((there) => isLevel(there, level))

    if (at !== -1) {
      left.splice(at, 1)
    }

    return at === -1
  })

  return alone.length + left.length
}

/** Whether something typed here belongs to a level that somebody else has taken off or renamed. */
function isSomethingGone(draft: Draft, rows: readonly Typed[]): boolean {
  return Object.keys(draft).some((key) => !rows.some(({ row }) => row === rowOf(key)))
}

/** The levels to save, or the sentence why they cannot be. */
function levelsOf(typed: readonly Typed[]): readonly Level[] | string {
  const levels: Level[] = []

  for (const [index, each] of typed.entries()) {
    const position = String(index + 1)
    const afterDays = wholeDays(each.afterDays)
    const termDays = wholeDays(each.termDays)
    const feeConsumerCents = each.feeConsumer.trim() === '' ? 0 : parseEuros(each.feeConsumer)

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
      !Number.isInteger(feeConsumerCents) ||
      feeConsumerCents < 0 ||
      feeConsumerCents > largestFeeCents
    ) {
      return `Stufe ${position}: Eine Gebühr ist ein Betrag in Euro und Cent, von null bis 1.000 €.`
    }

    levels.push({ name: each.name.trim(), afterDays, termDays, feeConsumerCents })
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
  // Kept here: the answer to a save draws the form anew, and with it the word
  // that it was saved would go, or why it was not.
  const [said, say, settled, rounds] = useSaidOf<Said>(JSON.stringify(levels.data))
  const saving = useIsMutating({ mutationKey: levelsKey }) > 0
  const [shown, round] = useStill(levels.data, saving, rounds)

  return (
    <SettingsPage active="mahnwesen" title="Mahnwesen" sub="Mahnstufen, Fristen und Gebühren.">
      <AsRead asked={levels} otherwise="Die Mahnstufen kamen nicht an." locked={mayWrite}>
        {(read) => (
          <LevelsForm
            // Drawn anew after a save. What somebody else sets meanwhile, the form follows.
            key={round}
            levels={shown ?? read}
            mayWrite={mayWrite}
            saving={saving}
            said={said}
            say={say}
            settled={settled}
          />
        )}
      </AsRead>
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
          Die Gebühr ist Schaden des Verzugs: Die Mahnung, die den Verzug erst herbeiführt, verlangt
          keine. Gegenüber Unternehmen geht sie in der Pauschale auf (§ 288 Abs. 5 BGB), deshalb
          gibt es die Gebühr nur gegenüber Verbrauchern, und sie darf nicht höher sein als der
          Schaden, der gewöhnlich entsteht (§ 309 Nr. 5 BGB), etwa Porto und Papier.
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
  saving,
  said,
  say,
  settled,
}: {
  readonly levels: readonly DunningLevel[]
  readonly mayWrite: boolean
  /** Whether levels are saved, also from a form that is gone. */
  readonly saving: boolean
  readonly said: Said | null
  readonly say: (said: Said | null, of?: SaidOf) => void
  readonly settled: (own: boolean) => void
}) {
  const queries = useQueryClient()
  const [known, setKnown] = useState(() => ({
    ...rowsAfter({ levels: [], rows: [] }, levels, 0),
    turn: 0,
  }))
  // Whether a save without an answer came through is only seen in what is read next,
  // and with several of them any may have: a later one holds what the earlier changed
  // as well, so it is the one closest to what stands there, or else the last.
  const [unsure, setUnsure] = useState<readonly Unsure[]>([])
  const [draft, setDraft, keep, , lost] = useFollowingDraft(draftOf(known))

  // What is read goes into the draft with the next render, once its rows are known.
  if (JSON.stringify(known.levels) !== JSON.stringify(levels)) {
    const [stored] = unsure
      .filter((each) => cameThrough(each, known, levels))
      .toSorted((one, other) => apart(one, levels) - apart(other, levels))
    const turn = known.turn + 1

    // What was sent is what stood there before this, then: the rest is somebody else's.
    stored?.keep()
    setUnsure([])
    setKnown({ ...rowsAfter(stored?.sent ?? known, levels, turn), turn })
  }

  const typed = rowsOf(draft)
  const trouble = said?.trouble
  const save = useMutation({
    mutationKey: levelsKey,
    mutationFn: (toSave: readonly Level[]) => saveDunningLevels(toSave),
    // The form stays held until the levels are read anew, which draws it again.
    onSuccess: async (_, sent) => {
      say({ trouble: null }, 'change')
      await readAnew(queries, levelsKey)

      // Beside what somebody else has set since, it would be said of theirs.
      settled(isSame(sent, queries.getQueryData<readonly DunningLevel[]>(levelsKey) ?? levels))
    },
    onError: (error, sent) => {
      lost(error, draft)

      if (!isRefusedForGood(error)) {
        const rows = { levels: sent, rows: typed.map(({ row }) => row) }

        setUnsure((earlier) => [
          {
            sent: rows,
            keep: () => {
              keep(draft, draftOf(rows))
            },
          },
          ...earlier,
        ])
      }

      say({ trouble: saidWhy(error, 'Die Mahnstufen ließen sich nicht speichern.') })
    },
  })

  function change(row: string, field: LevelField, value: string) {
    say(null)
    setDraft((before) => ({ ...before, [fieldOf(row, field)]: value }))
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
            disabled={saving}
            onClick={() => {
              say(null)
              // Behind all the others, also behind one that somebody else adds.
              const now = String(Date.now())
              const row = `new ${now}`

              setDraft((before) => ({
                ...before,
                [fieldOf(row, 'place')]: now,
                [fieldOf(row, 'name')]: '',
                [fieldOf(row, 'afterDays')]: '14',
                [fieldOf(row, 'termDays')]: '7',
                [fieldOf(row, 'feeConsumer')]: '',
              }))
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
            say({ trouble: read })

            return
          }

          save.mutate(read)
        }}
      >
        {/* Held while a save runs: the answer draws the levels anew, and what
            was typed meanwhile would be gone. */}
        <fieldset disabled={saving} className="m-0 flex min-w-0 flex-col gap-4 border-0 p-0">
          {isSomethingGone(draft, typed) ? (
            <div role="status">
              <SettingsText muted>
                Jemand anderes hat eine Stufe umbenannt oder entfernt, an der hier etwas geändert
                war. Diese Änderung ist weg.
              </SettingsText>
            </div>
          ) : null}
          {typed.map((each, index) => (
            <fieldset
              key={each.row}
              className="grid gap-3 border-b border-line pb-4 sm:grid-cols-[1fr_120px_110px_130px_auto]"
            >
              <legend className="sr-only">{`Stufe ${String(index + 1)}`}</legend>
              <Field
                label={index === 0 ? 'Stufe' : `Stufe ${String(index + 1)}`}
                name={`name-${String(index)}`}
                value={each.name}
                maxLength={60}
                disabled={!mayWrite}
                onChange={(event) => {
                  change(each.row, 'name', event.target.value)
                }}
              />
              <Field
                label={index === 0 ? 'Tage nach Fälligkeit' : 'Tage nach der vorigen'}
                name={`after-${String(index)}`}
                inputMode="numeric"
                value={each.afterDays}
                disabled={!mayWrite}
                onChange={(event) => {
                  change(each.row, 'afterDays', event.target.value)
                }}
              />
              <Field
                label="Neue Frist in Tagen"
                name={`term-${String(index)}`}
                inputMode="numeric"
                value={each.termDays}
                disabled={!mayWrite}
                onChange={(event) => {
                  change(each.row, 'termDays', event.target.value)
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
                  change(each.row, 'feeConsumer', event.target.value)
                }}
              />
              {mayWrite && typed.length > 1 ? (
                <div className="flex items-end">
                  <Button
                    size="small"
                    aria-label={`Stufe ${String(index + 1)} entfernen`}
                    onClick={() => {
                      say(null)
                      setDraft((before) =>
                        Object.fromEntries(
                          Object.entries(before).filter(([key]) => rowOf(key) !== each.row),
                        ),
                      )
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
              <Button tone="primary" icon={Check} type="submit" disabled={saving}>
                Speichern
              </Button>
              {said !== null && !trouble ? (
                <span className="text-[13px] text-done">Gespeichert.</span>
              ) : null}
            </div>
          ) : null}
        </fieldset>
      </form>
    </Panel>
  )
}
