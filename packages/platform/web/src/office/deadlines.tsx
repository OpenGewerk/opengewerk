import {
  deadlineIsLate,
  deadlineListColumns,
  deadlineReminderWords,
  leadProblem,
} from '@opengewerk/platform-domain'
import {
  keepPreviousData,
  useInfiniteQuery,
  useIsMutating,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { Check, RotateCcw, TriangleAlert } from 'lucide-react'
import { type ReactNode, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react'

import { Button } from '../components/button.js'
import { Field, SelectField } from '../components/field.js'
import { Panel, TablePanel } from '../components/panel.js'
import { Cell, Column } from '../components/table.js'
import { date, moment, today } from '../format.js'
import { useRight } from '../session/queries.js'
import { isRefusedForGood, RequestRefused } from '../sync/transport.js'
import {
  changeDeadline,
  type DeadlineFilter,
  type DeadlineKindView,
  deadlineKinds,
  deadlinePage,
  deadlineRun,
  deadlineTablePath,
  type DeadlineView,
  markDeadlineDone,
  reopenDeadline,
} from './deadline-requests.js'
import { useDoubts } from './doubts.js'
import { FromBefore, missing, together } from './from-before.js'
import { Chip, Empty, FilterSelect, NoteBox, PageHead, Screen } from './kit.js'
import { useTableExport } from './table-export.js'

function saidWhy(error: unknown, fallback: string): string {
  return error instanceof RequestRefused ? error.message : fallback
}

const filters: readonly { readonly value: DeadlineFilter; readonly label: string }[] = [
  { value: 'open', label: 'Offen' },
  { value: 'done', label: 'Erledigt' },
  { value: 'dropped', label: 'Entfallen' },
  { value: 'all', label: 'Alle' },
]

/** Somebody a deadline can be given to, as the application lists the people of the tenant. */
export interface DeadlineCandidate {
  readonly userId: string
  readonly name: string
  /** Whether the person can still sign in; somebody blocked is offered only where already chosen. */
  readonly active: boolean
}

/** The people of the tenant and who is looking, from a hook of the application. */
export interface DeadlinePeople {
  readonly me: string | null
  readonly people: readonly DeadlineCandidate[]
}

/** A column the application adds to the list, between what is due and who answers for it. */
export interface DeadlineColumn<View extends DeadlineView> {
  readonly header: string
  /** The width and the floor of the column, as the other columns have them. */
  readonly className: string
  /** What stands in the cell, and in the line under the title of a card on a phone. */
  readonly text: (deadline: View) => string | null | undefined
  /** What stands in the cell instead of the text: two lines with a link, for one. The card keeps the text. */
  readonly cell?: (deadline: View) => ReactNode
}

/** A filter the application adds to the list, between the kind and the person. */
export interface DeadlineListFilter {
  /** Its name in the address the list asks the server: "house". */
  readonly key: string
  /** What it says to a screen reader: "Nach Haus filtern". */
  readonly label: string
  /** The choice that narrows nothing: "Alle Häuser". */
  readonly all: string
  /** The width of the choice, as the other filters have one. */
  readonly width: string
  readonly options: readonly { readonly value: string; readonly label: string }[]
}

/** What the list says in the words of the application. */
export interface DeadlineListWords {
  /** The sentence under the title: what the list is and how a deadline comes about. */
  readonly sub: string
  /** What the search looks in, as its placeholder says it. */
  readonly searchPlaceholder: string
  /** What the list says when nothing at all is open, and how the first deadline comes. */
  readonly emptyOpen: string
}

/**
 * What ends a deadline in place of "Erledigt", where the application asks for
 * a record at its source: the day of an inspection, from which the next one
 * counts (opengewerk#1307). Without `label` nothing is offered, for whoever
 * may read the deadline and not write that record.
 */
export interface DeadlineOwnDone<View extends DeadlineView> {
  readonly applies: (deadline: View) => boolean
  readonly label: string | null
  /** The dialog of the application; `onDone` reads the list again. */
  readonly dialog: (deadline: View, on: DeadlineOwnDoneEnds) => ReactNode
}

export interface DeadlineOwnDoneEnds {
  readonly onDone: () => void
  readonly onClose: () => void
}

/** What the application hands the list of deadlines. */
export interface DeadlineListProps<View extends DeadlineView, Kind extends DeadlineKindView> {
  /** The rights of the application that read the deadlines and decide about them. */
  readonly rights: { readonly read: string; readonly write: string }
  readonly words: DeadlineListWords
  /** The people of the tenant, as a hook of the application. */
  readonly usePeople: () => DeadlinePeople
  /** Where the source of a deadline is found, and what it is called in the list. */
  readonly source: {
    readonly href: (deadline: View) => string | null
    readonly name: (deadline: View) => string
  }
  readonly columns?: readonly DeadlineColumn<View>[]
  /**
   * The filters of the application beside the kind and the person, asked of
   * the server by their key; what the search looks in beside the source and
   * the kind is the server's (`searchIn` of the rules).
   */
  readonly filters?: readonly DeadlineListFilter[]
  /** What the card of a deadline says beside the day it is due: the record it hangs on, for one. */
  readonly cardFacts?: (deadline: View) => ReactNode
  /** What ends some deadlines in place of "Erledigt"; left out, every one is marked done. */
  readonly ownDone?: DeadlineOwnDone<View>
  /** Who answers for a deadline of a kind when nobody has said otherwise, in words. */
  readonly responsibleLabel: (kind: Kind) => string
  /** The day an interval counts from, after "nach": "dem Festschreiben". */
  readonly anchorWords: (kind: Kind) => string
  /**
   * What the application does once a deadline here has changed, after the
   * deadlines are asked for anew: fetch what the server changed along with
   * it, whatever a deadline opened and closes again, for one.
   */
  readonly afterChange?: () => void
  /**
   * Whether the list is offered as a table (opengewerk-haustechnik#236):
   * where the application gives its rules what its columns hold there
   * (`listAsTable`). What the list shows under its filter, whole.
   */
  readonly table?: boolean
}

/**
 * Asks for the deadlines anew, then lets the application follow up. Waited for, it is done
 * once the list is read, also where that failed. A connection that goes while it is being read
 * holds it until it is back, and without one nothing would go out anyway.
 */
function useRefresh(afterChange: (() => void) | undefined): () => Promise<void> {
  const queries = useQueryClient()

  return () => {
    const read = queries.invalidateQueries({ queryKey: ['deadlines', 'list'] })

    void queries.invalidateQueries({
      queryKey: ['deadlines'],
      predicate: (query) => query.queryKey[1] !== 'list',
    })

    afterChange?.()

    return read
  }
}

/**
 * Everything that falls due, the list of deadlines (opengewerk-haustechnik#24).
 *
 * Nothing is created here: a deadline follows from its source, and the
 * sentence under the table says so. What a person decides is on the card that
 * opens above the list: a lead of its own, another person, done. A pass of the
 * engine that did not happen is said above the list.
 *
 * A tenant has a few thousand open deadlines, so the list asks the server for
 * a page at a time (opengewerk-haustechnik#104), narrowed there by the state,
 * the kind, the person, the search and the filters of the application.
 * Narrowed to one person it names no number, neither above the list nor under
 * it: no evaluation by person.
 */
export function DeadlineListScreen<View extends DeadlineView, Kind extends DeadlineKindView>(
  props: DeadlineListProps<View, Kind>,
) {
  const readsDeadlines = useRight(props.rights.read)
  const [status, setStatus] = useState<DeadlineFilter>('open')
  const [kind, setKind] = useState('')
  const [person, setPerson] = useState('')
  const [search, setSearch] = useState('')
  const [narrowing, setNarrowing] = useState<Readonly<Record<string, string>>>({})
  // Each opening of a card is one of its own, also of the same deadline again.
  const [opening, setOpening] = useState<{ readonly id: string } | null>(null)
  const editing = opening?.id ?? null
  // The one that is open now, for an answer to one that is closed.
  const shown = useRef(opening)

  useEffect(() => {
    shown.current = opening
  }, [opening])

  // The deadline whose own ending is asked for (`ownDone`), as it was when it
  // was opened. Its dialog belongs to the screen: in a row it would take on
  // the look of its cell, and go with the row when the list is read again.
  // With the card that was open then: an answer that comes late leaves one opened since alone.
  const [ending, setEnding] = useState<{
    readonly deadline: View
    readonly over: typeof opening
  } | null>(null)
  const onEnd = (deadline: View) => {
    setEnding({ deadline, over: opening })
  }
  // What went wrong with a deadline, one per deadline: while one change of it is on its way
  // no other goes out. Its card says it while that is open, and its line otherwise. Where the
  // line is gone with it, moved to a later day for one, the list does: saying nothing would
  // look like a success.
  const [failures, setFailures] = useState<readonly Failure<View>[]>([])
  const refresh = useRefresh(props.afterChange)
  const wanted = useDeferredValue(search.trim())
  const { people } = props.usePeople()

  const question = { status, kind, person, search: wanted, filters: narrowing }
  // What the list shows under its filter, whole and not a page, as a table (#236).
  const table = useTableExport(deadlineTablePath(question))
  const pages = useInfiniteQuery({
    queryKey: ['deadlines', 'list', question],
    queryFn: ({ pageParam }) => deadlinePage<View>({ ...question, offset: pageParam }),
    initialPageParam: 0,
    getNextPageParam: (last, all) =>
      last.more ? all.reduce((sum, page) => sum + page.rows.length, 0) : undefined,
    enabled: readsDeadlines,
    placeholderData: keepPreviousData,
    // A refusal is an answer: asking again brings the same one.
    retry: (count, error) => !(error instanceof RequestRefused) && count < 2,
  })
  const kinds = useQuery({
    queryKey: ['deadlines', 'kinds'],
    queryFn: () => deadlineKinds<Kind>(),
    enabled: readsDeadlines,
    staleTime: 5 * 60_000,
  })

  const first = pages.data?.pages[0]
  const rows = useMemo(() => pages.data?.pages.flatMap((page) => page.rows) ?? [], [pages.data])
  // Who can answer for a deadline: whoever works for the tenant and can sign
  // in; a deadline never waits with somebody blocked.
  const responsibles = useMemo(
    () =>
      people
        .filter((candidate) => candidate.active)
        .map((candidate) => [candidate.userId, candidate.name] as const)
        .sort(([, left], [, right]) => left.localeCompare(right, 'de')),
    [people],
  )
  const narrowed =
    kind !== '' ||
    person !== '' ||
    wanted !== '' ||
    Object.values(narrowing).some((value) => value !== '')
  /** A filter set anew, with the card of a deadline that may no longer be in the list closed. */
  const narrow = (change: () => void) => {
    change()
    setOpening(null)
    setFailures([])
  }

  /** Done with what was said of a deadline: read and left, or tried again. */
  const forget = (id: string | null) => {
    setFailures((before) => before.filter((each) => each.deadline.id !== id))
  }
  const onFailed = (now: Failure<View>) => {
    setFailures((before) => [...before.filter((each) => each.deadline.id !== now.deadline.id), now])
  }
  const troubleOf = (id: string) => failures.find((each) => each.deadline.id === id)?.said ?? null

  const opened = rows.find((row) => row.id === editing) ?? null
  const openedKind =
    opened && Array.isArray(kinds.data)
      ? (kinds.data.find((candidate) => candidate.key === opened.kind) ?? null)
      : null
  const onCard = opened && openedKind ? opened.id : null
  // A dropped one has no buttons, and with them no place for it in its line.
  const unseen = failures.filter(
    ({ deadline }) =>
      deadline.id !== onCard &&
      !rows.some((row) => row.id === deadline.id && row.status !== 'dropped'),
  )

  return (
    <Screen>
      <PageHead
        title="Fristen"
        sub={props.words.sub}
        {...(status === 'open' && first && first.total !== null
          ? { count: `${first.total.toLocaleString('de-DE')} offen` }
          : {})}
        {...(props.table === true && readsDeadlines ? { actions: table.button } : {})}
      />
      {props.table === true ? table.trouble : null}
      {!readsDeadlines ? (
        <p className="text-[13px] leading-[1.4] text-ink-muted">
          Fristen sehen darf dieser Zugang nicht.
        </p>
      ) : (
        <>
          <DeadlineRunNote />
          <div className="flex flex-wrap items-center gap-[9px]">
            <label className="sr-only" htmlFor="fristen-suche">
              Fristen durchsuchen
            </label>
            <input
              id="fristen-suche"
              type="search"
              value={search}
              placeholder={props.words.searchPlaceholder}
              onChange={(event) => {
                setSearch(event.target.value)
                // The card stays open over it, with what it says.
                setFailures((before) => before.filter((each) => each.deadline.id === onCard))
              }}
              className="h-8 w-[260px] rounded-control border border-line-strong bg-surface px-2.5 text-[14px] text-ink max-lg:h-10 max-lg:w-full"
            />
            {filters.map((filter) => (
              <Chip
                key={filter.value}
                pressed={status === filter.value}
                onPress={() => {
                  // Pressed once more it narrows nothing, and an open card keeps what it holds.
                  if (filter.value !== status) {
                    narrow(() => {
                      setStatus(filter.value)
                    })
                  }
                }}
              >
                {filter.label}
              </Chip>
            ))}
            <div className="grow max-lg:hidden" />
            <FilterSelect
              label="Nach Art filtern"
              width="w-[230px]"
              value={kind}
              onChange={(value) => {
                narrow(() => {
                  setKind(value)
                })
              }}
              options={[
                { value: '', label: 'Alle Arten' },
                ...(Array.isArray(kinds.data) ? kinds.data : []).map((entry) => ({
                  value: entry.key,
                  label: entry.title,
                })),
              ]}
            />
            {(props.filters ?? []).map((filter) => (
              <FilterSelect
                key={filter.key}
                label={filter.label}
                width={filter.width}
                value={narrowing[filter.key] ?? ''}
                onChange={(value) => {
                  narrow(() => {
                    setNarrowing((before) => ({ ...before, [filter.key]: value }))
                  })
                }}
                options={[{ value: '', label: filter.all }, ...filter.options]}
              />
            ))}
            <FilterSelect
              label="Nach Person filtern"
              width="w-[190px]"
              value={person}
              onChange={(value) => {
                narrow(() => {
                  setPerson(value)
                })
              }}
              options={[
                { value: '', label: 'Alle Personen' },
                ...responsibles.map(([userId, name]) => ({ value: userId, label: name })),
              ]}
            />
          </div>

          {pages.isFetching
            ? null
            : unseen.map(({ deadline, said }) => (
                <p key={deadline.id} role="alert" className="m-0 text-[13px] text-conflict">
                  {`${deadline.kindTitle}, ${props.source.name(deadline)}: ${said}`}
                </p>
              ))}
          {opened && openedKind ? (
            <DeadlineCard
              key={opened.id}
              deadline={opened}
              kind={openedKind}
              props={props}
              onEnd={() => {
                onEnd(opened)
              }}
              trouble={troubleOf(opened.id)}
              onTry={() => {
                forget(opened.id)
              }}
              onFailed={onFailed}
              onClose={() => {
                forget(opened.id)
                setOpening(null)
              }}
              // Only itself: an answer that comes late finds another one open by then.
              onSaved={() => {
                if (shown.current === opening) {
                  setOpening(null)
                }
              }}
            />
          ) : null}
          {ending === null || props.ownDone === undefined ? null : (
            <OwnEnding
              deadline={ending.deadline}
              dialog={props.ownDone.dialog}
              onDone={() => {
                void refresh()

                if (shown.current === ending.over) {
                  forget(ending.deadline.id)
                  setOpening((now) => (now?.id === ending.deadline.id ? null : now))
                }
              }}
              // Only itself: an answer that comes late finds another one open by then.
              onClose={() => {
                setEnding((now) => (now === ending ? null : now))
              }}
            />
          )}

          <FromBefore asked={together(pages)} />
          {pages.isPending ? (
            <p className="text-[13px] text-ink-muted">Wird geladen.</p>
          ) : missing(pages) ? (
            <p className="text-[13px] text-ink-muted">
              {saidWhy(pages.error, 'Die Fristen kamen nicht an.')}
            </p>
          ) : (
            <DeadlineTable
              rows={rows}
              empty={rows.length === 0 && !narrowed ? status : null}
              selected={editing}
              onEdit={(id) => {
                if (id !== editing) {
                  forget(editing)
                  setOpening({ id })
                }
              }}
              onEnd={onEnd}
              troubleOf={(id) => (id === onCard ? null : troubleOf(id))}
              onTry={forget}
              onFailed={onFailed}
              props={props}
              footer={
                first?.total === null && !pages.hasNextPage ? null : (
                  <>
                    <span className="numeric">
                      {first?.total === null || first?.total === undefined
                        ? ''
                        : `${rows.length.toLocaleString('de-DE')} von ${first.total.toLocaleString('de-DE')}`}
                    </span>
                    <span className="grow" />
                    {pages.hasNextPage ? (
                      <Button
                        size="small"
                        disabled={pages.isFetchingNextPage}
                        onClick={() => {
                          void pages.fetchNextPage()
                        }}
                      >
                        Weitere laden
                      </Button>
                    ) : null}
                  </>
                )
              }
            />
          )}
        </>
      )}
    </Screen>
  )
}

/**
 * Said above the list when the engine has not gone through the deadlines of
 * the tenant for too long, or failed the last time: a reminder that never came
 * looks exactly like one that was not due, and this is where it shows. Nothing
 * while all is well, nothing while the answer is on its way.
 *
 * It says what may be missing and not that nothing happened: a pass that
 * fails over one reminder has written the deadlines before it and made every
 * other reminder.
 */
function DeadlineRunNote() {
  const run = useQuery({
    queryKey: ['deadlines', 'run'],
    queryFn: deadlineRun,
    staleTime: 60_000,
    retry: false,
  })

  if (!run.data?.behind) {
    return null
  }

  const { succeededAt, failedAt } = run.data
  const said =
    failedAt !== null && (succeededAt === null || failedAt > succeededAt)
      ? `Der letzte Abgleich der Fristen am ${moment(failedAt)} ist gescheitert.`
      : succeededAt === null
        ? 'Die Fristen wurden noch nie abgeglichen.'
        : `Die Fristen wurden zuletzt am ${moment(succeededAt)} abgeglichen.`

  return (
    <div role="alert">
      <NoteBox tone="conflict" icon={TriangleAlert}>
        {said} Bis der Abgleich wieder durchläuft, können neue Fristen fehlen und Erinnerungen
        ausbleiben. Wer die Instanz betreibt, findet den Grund im Protokoll der Anwendung.
      </NoteBox>
    </div>
  )
}

/** The table of the list, with a box per deadline on a phone. */
function DeadlineTable<View extends DeadlineView, Kind extends DeadlineKindView>({
  rows,
  empty,
  selected,
  onEdit,
  onEnd,
  troubleOf,
  onTry,
  onFailed,
  props,
  footer,
}: {
  readonly rows: readonly View[]
  /** The state asked for, when the server had nothing in it at all. */
  readonly empty: DeadlineFilter | null
  readonly selected: string | null
  readonly onEdit: (id: string) => void
  readonly onEnd: (deadline: View) => void
  /** What the line of a deadline says went wrong; null where its card says it. */
  readonly troubleOf: (id: string) => string | null
  readonly onTry: (id: string) => void
  readonly onFailed: (failure: Failure<View>) => void
  readonly props: DeadlineListProps<View, Kind>
  /** How many of how many are shown, and the way to the next page; null for none. */
  readonly footer: ReactNode
}) {
  const writes = useRight(props.rights.write)
  const now = today()
  const columns = props.columns ?? []
  const note =
    'Fristen entstehen von selbst aus ihrer Quelle, angelegt wird keine von Hand. Wie viele Tage vorher erinnert wird, gibt die Art vor, unter „Einstellungen“, „Fristen“.'

  if (empty !== null) {
    return (
      <Panel>
        <Empty>{empty === 'open' ? props.words.emptyOpen : 'Hier steht keine Frist.'}</Empty>
      </Panel>
    )
  }

  const actions = (deadline: View) =>
    writes ? (
      <RowActions
        deadline={deadline}
        onEdit={onEdit}
        onEnd={onEnd}
        trouble={troubleOf(deadline.id)}
        onTry={() => {
          onTry(deadline.id)
        }}
        onFailed={onFailed}
        props={props}
      />
    ) : null

  return (
    <TablePanel
      caption="Fristen"
      note={note}
      footer={footer}
      cards={rows.map((deadline) => {
        const href = props.source.href(deadline)

        return {
          key: deadline.id,
          title: href ? (
            <Link to={href} className="text-inherit no-underline hover:underline">
              {props.source.name(deadline)}
            </Link>
          ) : (
            props.source.name(deadline)
          ),
          sub: [
            deadline.kindTitle,
            ...columns.map((column) => column.text(deadline)),
            deadline.responsible?.name,
          ]
            .filter(Boolean)
            .join(' · '),
          right: (
            <span
              className={deadlineIsLate(deadline, now) ? 'font-semibold text-conflict' : undefined}
            >
              {date(deadline.dueOn)}
            </span>
          ),
          actions: actions(deadline),
        }
      })}
      cardsEmpty="Keine Frist passt zur Suche."
    >
      <thead>
        <tr>
          {/* Each column has a floor as well as its width. Without one a
              table next to the navigation, 770 pixels at 1024, squeezed the
              one column without a width, the one that says what is due, to
              92 pixels; with them it keeps its columns and the frame scrolls,
              as the board "Breiten und Auflösungen" has it. */}
          <Column className="w-[110px] min-w-[88px]">{deadlineListColumns.due}</Column>
          <Column className="min-w-[180px]">{deadlineListColumns.subject}</Column>
          {columns.map((column) => (
            <Column key={column.header} className={column.className}>
              {column.header}
            </Column>
          ))}
          <Column className="w-[130px] min-w-[110px]">{deadlineListColumns.responsible}</Column>
          <Column className="w-[150px] min-w-[130px]">{deadlineListColumns.reminder}</Column>
          {writes ? (
            <Column numeric className="w-[160px] min-w-[150px]">
              <span className="sr-only">Ändern</span>
            </Column>
          ) : null}
        </tr>
      </thead>
      <tbody>
        {rows.map((deadline) => {
          const href = props.source.href(deadline)

          return (
            <tr key={deadline.id} className={deadline.id === selected ? 'bg-selected' : undefined}>
              <Cell>
                {deadlineIsLate(deadline, now) ? (
                  <>
                    <span className="font-semibold text-conflict">{date(deadline.dueOn)}</span>
                    <span className="block text-[12px] text-conflict">überfällig</span>
                  </>
                ) : (
                  date(deadline.dueOn)
                )}
              </Cell>
              <Cell>
                {href ? (
                  <Link to={href} className="text-inherit no-underline hover:underline">
                    {props.source.name(deadline)}
                  </Link>
                ) : (
                  props.source.name(deadline)
                )}
                <span className="block text-[12px] text-ink-faint">{deadline.kindTitle}</span>
              </Cell>
              {columns.map((column) => (
                <Cell key={column.header}>
                  {column.cell ? column.cell(deadline) : (column.text(deadline) ?? '')}
                </Cell>
              ))}
              <Cell>{deadline.responsible?.name ?? ''}</Cell>
              <Cell
                className={deadline.remindedFor === deadline.dueOn ? 'text-ink-muted' : undefined}
              >
                {deadlineReminderWords(deadline)}
              </Cell>
              {writes ? <Cell numeric>{actions(deadline)}</Cell> : null}
            </tr>
          )
        })}
      </tbody>
    </TablePanel>
  )
}

/** What went wrong, with the deadline it was about as the page showed it. */
interface Failure<View extends DeadlineView> {
  readonly deadline: View
  readonly said: string
}

/** What goes for every change of a deadline, from its line and from its card. */
const changeOf = (id: string) => ({
  mutationKey: ['deadline-change', id],
  // Without a connection it would wait for one, with the deadline locked until then.
  networkMode: 'always' as const,
})

/**
 * Whether a change of this deadline is on its way, from its line or its card, also from one
 * left since. Nothing else goes out of it until then: the answers could come in any order, and
 * the last one would stand for what came of the other (opengewerk#1522).
 */
function useBeingChanged(id: string): boolean {
  return useIsMutating({ mutationKey: changeOf(id).mutationKey }) > 0
}

/** The buttons of a row: open it for a change, and done or back again. */
function RowActions<View extends DeadlineView, Kind extends DeadlineKindView>({
  deadline,
  onEdit,
  onEnd,
  trouble,
  onTry,
  onFailed,
  props,
}: {
  readonly deadline: View
  readonly onEdit: (id: string) => void
  readonly onEnd: (deadline: View) => void
  readonly trouble: string | null
  readonly onTry: () => void
  readonly onFailed: (failure: Failure<View>) => void
  readonly props: DeadlineListProps<View, Kind>
}) {
  const refresh = useRefresh(props.afterChange)
  const reread = useRefresh(undefined)
  const own = ownDoneOf(deadline, props)
  const busy = useBeingChanged(deadline.id)
  const settle = useMutation({
    ...changeOf(deadline.id),
    mutationFn: () =>
      deadline.status === 'done' ? reopenDeadline(deadline.id) : markDeadlineDone(deadline),
    onMutate: onTry,
    // Locked until the list says so too: pressed again before, it would be refused.
    onSuccess: refresh,
    onError: (error) => {
      onFailed({ deadline, said: saidWhy(error, 'Das ließ sich nicht speichern.') })
      // Refused, the deadline is another one than the list shows. Without an answer
      // it may be done all the same, and with it what the application keeps beside it.
      void (isRefusedForGood(error) ? reread : refresh)()
    },
  })

  if (deadline.status === 'dropped') {
    return null
  }

  return (
    <span className="inline-flex flex-wrap items-center justify-end gap-1">
      {deadline.status === 'open' ? (
        <Button
          size="small"
          aria-label={`Frist zu ${props.source.name(deadline)} ändern`}
          onClick={() => {
            onEdit(deadline.id)
          }}
        >
          Ändern
        </Button>
      ) : null}
      {own === null ? (
        <Button
          size="small"
          icon={deadline.status === 'done' ? RotateCcw : undefined}
          disabled={busy}
          onClick={() => {
            settle.mutate()
          }}
        >
          {deadline.status === 'done' ? 'Wieder öffnen' : 'Erledigt'}
        </Button>
      ) : own.label === null ? null : (
        <Button
          size="small"
          disabled={busy}
          onClick={() => {
            onEnd(deadline)
          }}
        >
          {own.label}
        </Button>
      )}
      {trouble ? (
        <span role="alert" className="basis-full text-[12px] leading-[1.35] text-conflict">
          {trouble}
        </span>
      ) : null}
    </span>
  )
}

/** The dialog of the application that ends a deadline in place of "Erledigt". */
function OwnEnding<View extends DeadlineView>({
  deadline,
  dialog,
  onDone,
  onClose,
}: DeadlineOwnDoneEnds & {
  readonly deadline: View
  readonly dialog: DeadlineOwnDone<View>['dialog']
}) {
  return dialog(deadline, { onDone, onClose })
}

/** What ends this deadline in place of "Erledigt", while it is open; null where nothing does. */
function ownDoneOf<View extends DeadlineView, Kind extends DeadlineKindView>(
  deadline: View,
  props: DeadlineListProps<View, Kind>,
): DeadlineOwnDone<View> | null {
  return deadline.status === 'open' && props.ownDone?.applies(deadline) === true
    ? props.ownDone
    : null
}

/** How far the due day lies after the anchor, in the unit of the kind, for the card. */
function intervalSaid(deadline: DeadlineView, kind: DeadlineKindView, anchor: string): string {
  if (kind.intervalDays !== null) {
    const days = Math.round(
      (Date.parse(`${deadline.dueOn}T00:00:00Z`) - Date.parse(`${deadline.anchorOn}T00:00:00Z`)) /
        86_400_000,
    )

    return days > 0 ? `, ${String(days)} Tage nach ${anchor} am ${date(deadline.anchorOn)}` : ''
  }

  if (kind.intervalMonths !== undefined && kind.intervalMonths !== null) {
    const months =
      (Number(deadline.dueOn.slice(0, 4)) - Number(deadline.anchorOn.slice(0, 4))) * 12 +
      Number(deadline.dueOn.slice(5, 7)) -
      Number(deadline.anchorOn.slice(5, 7))

    return months > 0
      ? `, ${String(months)} ${months === 1 ? 'Monat' : 'Monate'} nach ${anchor} am ${date(deadline.anchorOn)}`
      : ''
  }

  return ''
}

/** The card above the list for one deadline: its own lead, its own person, done. */
function DeadlineCard<View extends DeadlineView, Kind extends DeadlineKindView>({
  deadline,
  kind,
  props,
  onEnd,
  trouble,
  onTry,
  onFailed,
  onClose,
  onSaved,
}: {
  readonly deadline: View
  readonly kind: Kind
  readonly props: DeadlineListProps<View, Kind>
  readonly onEnd: () => void
  readonly trouble: string | null
  readonly onTry: () => void
  readonly onFailed: (failure: Failure<View>) => void
  readonly onClose: () => void
  /** The change or the ending came through. */
  readonly onSaved: () => void
}) {
  const refresh = useRefresh(props.afterChange)
  const reread = useRefresh(undefined)
  const { me, people } = props.usePeople()
  // Null until somebody touches the field: until then it shows the deadline as
  // it is now, which may be another one than the card was opened with.
  const [ownLead, setOwnLead] = useState<string | null>(null)
  const [ownResponsible, setOwnResponsible] = useState<string | null>(null)
  const lead = ownLead ?? (deadline.ownLeadDays === null ? '' : String(deadline.ownLeadDays))
  const responsible = ownResponsible ?? deadline.ownResponsibleUserId ?? ''
  const own = ownDoneOf(deadline, props)
  const busy = useBeingChanged(deadline.id)

  const typed = lead.trim()
  const leadDays = typed === '' ? null : Number(typed)
  const problem = leadDays === null ? null : leadProblem(leadDays)
  const kindLead = kind.setting.leadDays ?? kind.leadDays
  const label = props.responsibleLabel(kind)
  const responsibleUserId = responsible || null
  // What changed and nothing else (opengewerk-haustechnik#31). Sent whole, a
  // new lead put back the person somebody else had chosen while the card was
  // open, and a new person hands the task of the day on.
  //
  // And what a save without an answer asked for (opengewerk#1522): it may have
  // come through, and set back it would look as if nothing had changed.
  const unsure = useDoubts({
    leadDays: String(deadline.ownLeadDays ?? ''),
    responsibleUserId: deadline.ownResponsibleUserId ?? '',
  })
  const change = {
    ...(leadDays !== deadline.ownLeadDays || unsure.has('leadDays') ? { leadDays } : {}),
    ...(responsibleUserId !== deadline.ownResponsibleUserId || unsure.has('responsibleUserId')
      ? { responsibleUserId }
      : {}),
  }
  const changed = Object.keys(change).length > 0

  const save = useMutation({
    ...changeOf(deadline.id),
    mutationFn: (sent: typeof change) => changeDeadline(deadline.id, sent),
    onMutate: onTry,
    onSuccess: () => {
      onSaved()

      return refresh()
    },
    onError: (error) => {
      onFailed({ deadline, said: saidWhy(error, 'Die Frist ließ sich nicht speichern.') })

      if (!isRefusedForGood(error)) {
        // It may have come through, and the list behind the card then says so.
        // With another person it can leave a list of the one from before, and
        // the card with it: the list says then what went wrong.
        void refresh()
      }
    },
  })
  const done = useMutation({
    ...changeOf(deadline.id),
    mutationFn: () => markDeadlineDone(deadline),
    onMutate: onTry,
    onSuccess: () => {
      onSaved()

      return refresh()
    },
    onError: (error) => {
      onFailed({
        deadline,
        said: saidWhy(error, 'Die Frist ließ sich nicht als erledigt markieren.'),
      })
      // Due on another day by now: the card shows that day, and a second try
      // is for it and not for the old one again. Without an answer it may be done.
      void (isRefusedForGood(error) ? reread : refresh)()
    },
  })

  // With the answer the card closes, and what was typed meanwhile would go with it.
  const closing = save.isPending || done.isPending

  const options = [
    { value: '', label: `Wie die Art vorgibt: ${label}` },
    ...people
      .filter((candidate) => candidate.active || candidate.userId === deadline.ownResponsibleUserId)
      .map((candidate) => ({
        value: candidate.userId,
        label: candidate.userId === me ? `${candidate.name} (du)` : candidate.name,
      })),
  ]

  return (
    <Panel title={`Frist: ${deadline.kindTitle}, ${deadline.source.label}`}>
      <div className="mb-3 flex flex-wrap gap-x-[22px] gap-y-1.5 text-[13px] text-ink-muted">
        <span>
          Fällig am <strong className="text-ink">{date(deadline.dueOn)}</strong>
          {intervalSaid(deadline, kind, props.anchorWords(kind))}
        </span>
        {props.cardFacts?.(deadline) ?? null}
      </div>
      <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)]">
        {kind.waitsForTheDay === true ? null : (
          <Field
            label="Vorlauf in Tagen"
            numeric
            inputMode="numeric"
            value={lead}
            disabled={closing}
            placeholder={String(kindLead)}
            onChange={(event) => {
              setOwnLead(event.target.value)
            }}
            hint={`Leer: die Vorgabe der Art, zurzeit ${String(kindLead)} Tage. Erinnert wird so viele Tage vor der Fälligkeit.`}
            {...(problem ? { problem } : {})}
          />
        )}
        <SelectField
          label="Verantwortlich"
          value={responsible}
          disabled={closing}
          onChange={setOwnResponsible}
          options={options}
          hint={`Die Vorgabe der Art: ${label.replace(/^\S/, (first) => first.toLocaleLowerCase('de'))}.`}
        />
      </div>
      {trouble ? (
        <p role="alert" className="mt-3 text-[13px] text-conflict">
          {trouble}
        </p>
      ) : null}
      <div className="mt-3 flex flex-wrap items-center gap-2">
        {own === null ? (
          <Button
            icon={Check}
            disabled={busy}
            onClick={() => {
              done.mutate()
            }}
          >
            Als erledigt markieren
          </Button>
        ) : own.label === null ? null : (
          <Button
            icon={Check}
            disabled={busy}
            onClick={() => {
              onEnd()
            }}
          >
            {own.label}
          </Button>
        )}
        <div className="grow" />
        <Button onClick={onClose}>Abbrechen</Button>
        <Button
          tone="primary"
          icon={Check}
          disabled={!changed || problem !== null || busy}
          onClick={() => {
            save.mutate(change, {
              // Here and not above, which would go by what the list says when the answer
              // is given up, and that may be the change itself already.
              onError: (error, sent) => {
                if (!isRefusedForGood(error)) {
                  unsure.add({
                    ...(sent.leadDays === undefined
                      ? {}
                      : { leadDays: String(sent.leadDays ?? '') }),
                    ...(sent.responsibleUserId === undefined
                      ? {}
                      : { responsibleUserId: sent.responsibleUserId ?? '' }),
                  })
                }
              },
            })
          }}
        >
          Speichern
        </Button>
      </div>
    </Panel>
  )
}
