import { isPicture, sameValue } from '@opengewerk/platform-domain'
import type { Operation, RecordState, SyncConflict, SyncValue } from '@opengewerk/platform-domain'
import { FileText, ImageIcon, Server, Smartphone } from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import { Fragment, useEffect, useId, useState } from 'react'
import type { ReactNode } from 'react'

import { useApplication } from '../application.js'
import type { ManyInOne, RecordWords, TakeApart } from '../application.js'
import { Button } from '../components/button.js'
import { Panel, TablePanel } from '../components/panel.js'
import { Card, useEntry } from '../components/surface.js'
import { Cell, Column } from '../components/table.js'
import { moment } from '../format.js'
import { refusalFor, refusalText } from './client.js'
import type { RefusedOperation, SyncClient } from './client.js'
import { useSync, useSyncStatus } from './provider.js'
import type { UnownedChanges, WaitingFile } from './store.js'

/**
 * What somebody has to decide about the exchange, in both entries: the
 * conflicts with both versions beside each other, and the entry the server
 * refused outright. The screens around them are `SyncScreen` in the office
 * and `ConflictScreen` on site.
 *
 * What a record is called, how its values are written, which conflicts no
 * version settles, what other way out there is and which conflict it decides
 * in a card of its own, the application says (`records` in its value, ADR
 * 0010).
 */

/**
 * Why the two sides disagree, said once, in words somebody can act on.
 *
 * The same sentences the refusal on the device uses, because it is the same
 * question answered at two moments: before sending, when the device could work
 * it out itself, and after, when only the server could.
 */
function reasonText({ reason, fields }: SyncConflict): string {
  // With a field it is not the record that is gone, but what the field names.
  return reason === 'record_missing' && fields.length > 0
    ? 'Etwas, worauf sich die Änderung bezieht, gibt es nicht mehr.'
    : refusalText[reason]
}

/**
 * A value the way the application's screens show it. What neither the
 * foundation nor the application knows stays raw, which is visibly a gap and
 * better than an empty cell.
 */
function shown(words: RecordWords, field: string, value: SyncValue | undefined): string {
  if (value === null || value === undefined) {
    return 'leer'
  }

  if (typeof value === 'boolean') {
    return value ? 'ja' : 'nein'
  }

  return words.valueText(field, value) ?? String(value)
}

/**
 * What takes the field of a conflict apart, once it is there: 'loading' until
 * then, 'failed' where it could not be loaded, and null where there is nothing
 * to take apart.
 */
function useTakeApart(many: ManyInOne | null): TakeApart | 'loading' | 'failed' | null {
  const [loaded, setLoaded] = useState<{
    readonly of: ManyInOne
    readonly take: TakeApart | 'failed'
  } | null>(null)

  useEffect(() => {
    if (many === null) {
      return
    }

    let gone = false
    const say = (take: TakeApart | 'failed') => {
      if (!gone) {
        setLoaded({ of: many, take })
      }
    }

    many.load().then(say, () => {
      say('failed')
    })

    return () => {
      gone = true
    }
  }, [many])

  return many === null ? null : loaded?.of === many ? loaded.take : 'loading'
}

/** One row of the card: a field, or one of the answers it holds. */
interface Row {
  readonly key: string
  readonly label: string
  readonly wanted: string
  readonly seen: string
  readonly found: string
}

/**
 * A conflict in the office, as the board "Abgleich und Konflikt" frames it: a
 * red edge, and in a red head what kind of record, which one and why.
 */
function ConflictFrame({
  kind,
  title,
  reason,
  children,
}: {
  readonly kind: string
  readonly title: string
  /** Why it is a conflict; none for one whose record the person no longer sees (#697). */
  readonly reason: string | null
  readonly children: ReactNode
}) {
  const heading = useId()

  return (
    <section
      aria-labelledby={heading}
      className="min-w-0 overflow-clip rounded-[6px] border-2 border-conflict bg-surface [--surface-here:var(--color-surface)]"
    >
      <div className="border-b border-conflict-edge bg-conflict-fill px-4 py-3">
        <p className="font-condensed text-[12px] font-semibold tracking-[1.1px] text-conflict uppercase">
          {kind}
        </p>
        <h2 id={heading} className="text-[16px] font-bold text-conflict [overflow-wrap:anywhere]">
          {title}
        </h2>
        {reason === null ? null : (
          <p className="mt-[3px] text-[14px] text-conflict-ink">{reason}</p>
        )}
      </div>
      <div className="flex flex-col gap-3 px-4 py-3.5">{children}</div>
    </section>
  )
}

/**
 * A conflict whose record the person no longer sees (#697): since #696 the
 * server sends it without fields and values, so that it can be closed and
 * says no more than that it is there. Without a word the empty card looked
 * like a fault of the screen.
 */
function withheld(conflict: SyncConflict): boolean {
  return (
    conflict.fields.length === 0 &&
    Object.keys(conflict.wanted).length === 0 &&
    Object.keys(conflict.seen).length === 0 &&
    Object.keys(conflict.found).length === 0
  )
}

const withheldText =
  'Diesen Datensatz siehst du nicht mehr, deshalb wurde deine Änderung nicht übernommen.'

/** The name of a field at the head of its row, as a row header. */
function FieldName({ children }: { readonly children: string }) {
  return (
    <th
      scope="row"
      className="border-b border-row px-2 py-[7px] text-left font-medium leading-[1.2] text-ink first:pl-3.5 max-lg:py-3"
    >
      {children}
    </th>
  )
}

/**
 * Where a conflicting change was made, as far as a person can tell: on this
 * device or on another one. The key of a device is a UUID and says nothing to
 * anybody who reads it (#271).
 */
function madeOn(conflict: SyncConflict, deviceId: string): string {
  return conflict.deviceId === deviceId ? 'auf diesem Gerät' : 'auf einem anderen Gerät'
}

/**
 * One conflict, both versions beside each other.
 *
 * Three columns and not two, and the third is the one that explains the other
 * two. `seen` is what the device had in front of it when somebody made the
 * change; without it a person sees two values and no reason why anyone would
 * have typed either. With it the story is complete: it said this, I made it
 * that, and meanwhile it had become something else.
 *
 * The decision is made here, on the device, which ADR 0005 asks for and the
 * site entry needs: whoever works away from a desk cannot wait for an office
 * to arbitrate. Taking the device's version is an ordinary change and goes
 * through the outbox like any other, so it is subject to the same rules and
 * lands in the same audit log. Nothing about deciding a conflict is a back
 * door.
 *
 * Where the application has another way out (#139, ADR 0005 point 4), the
 * card offers it in place of the device's version, which could not win there,
 * and the way takes every conflict of its group at once.
 */
function ConflictCard({
  conflict,
  onMade,
}: {
  readonly conflict: SyncConflict
  readonly onMade: (summary: string) => void
}) {
  const client = useSync()
  const { records: words } = useApplication()
  const { conflicts } = useSyncStatus()
  const [working, setWorking] = useState(false)
  const [trouble, setTrouble] = useState<string | null>(null)
  const way = words.otherWay
  const group = way ? way.groupOf(client, conflict) : null

  // A record the server refused to create is on neither side, and then what
  // the device wanted is the only thing that can name it.
  const known = client.get(conflict.entity, conflict.recordId)
  const record = known ?? conflict.wanted
  // A deletion shows nothing of the record that a change to it would show in:
  // it is decided about as it was when the card came up, until that is said.
  const [judged, setJudged] = useState(known)

  // Where the record came to this device only with the card on the screen.
  if (judged === null && known !== null) {
    setJudged(known)
  }

  // What the system holds for a field: what the server put down with the
  // conflict, and where it put down only the field that stops the change, as
  // for a record fixed in the meantime, the record as the server last sent
  // it, without what still waits in the outbox. That is the state "Stand im
  // System behalten" keeps.
  const confirmed = client.confirmed(conflict.entity, conflict.recordId)
  const inSystem = (field: string): SyncValue | undefined =>
    Object.hasOwn(conflict.found, field) ? conflict.found[field] : confirmed?.[field]
  const sentence = words.settledElsewhere[conflict.entity] ?? null
  const settled = typeof sentence === 'function' ? sentence(conflict) : sentence
  const named = words.manyInOne?.[conflict.entity]
  const many = named && Object.hasOwn(conflict.wanted, named.field) ? named : null
  const takeApart = useTakeApart(many)
  /** The field in its answers, over what it holds by now. */
  const apart = (found: SyncValue | undefined) =>
    typeof takeApart === 'function' ? takeApart(client, conflict, record, found) : null

  // Where the other way is open, the server names the field that stops the
  // change, and that is no row anybody can decide on. What the device wrote
  // is: the fields the way chooses, beside what the system holds. So it is
  // for a record fixed in the meantime with no other way open: what the
  // device wrote stays to be seen, though only the system's state can stay.
  const involved =
    way && group !== null
      ? way.fields(conflict.wanted)
      : conflict.reason === 'record_is_fixed' && Object.keys(conflict.wanted).length > 0
        ? Object.keys(conflict.wanted)
        : conflict.fields.length > 0
          ? // What nobody else changed is held back with what collided, and lost
            // with it where the state in the system stays (opengewerk#1367).
            [
              ...conflict.fields,
              // Not of a record the server refused to make: there is nothing
              // beside it, and the keys and marks of it would bury the reason.
              ...Object.keys(conflict.wanted).filter(
                (field) =>
                  known !== null &&
                  !conflict.fields.includes(field) &&
                  !sameValue(conflict.wanted[field], inSystem(field)),
              ),
            ]
          : Object.keys(conflict.wanted)
  const onlyOnDevice = group !== null && known === null
  // Said by the mark it would have set, and before #1397 by nothing at all,
  // which outside a group is also what a conflict without its values says.
  const deletes = typeof conflict.wanted['deletedAt'] === 'string'
  const deleting =
    (deletes && (known !== null || group !== null)) ||
    (group !== null && Object.keys(conflict.wanted).length === 0)
  const entry = useEntry()
  // Nobody can decide about answers that are not to be seen, and taken without
  // being put together they would take back what others entered since.
  const unread = takeApart === 'loading' || takeApart === 'failed'
  const rows = involved.flatMap((field): readonly Row[] => {
    // It is about the whole record, and said in a sentence.
    if (deleting) {
      return []
    }

    if (many?.along?.includes(field) && !conflict.fields.includes(field)) {
      return []
    }

    // As the server sent it last: what it put down with the conflict may be
    // older, and the answers entered since are not the device's to change.
    const answers =
      field === many?.field
        ? apart(confirmed && field in confirmed ? confirmed[field] : inSystem(field))?.answers
        : undefined

    return (
      answers ?? [
        {
          key: field,
          label: words.fieldLabel(field),
          wanted: shown(words, field, conflict.wanted[field]),
          seen: shown(words, field, conflict.seen[field]),
          found: shown(words, field, inSystem(field)),
        },
      ]
    )
  })
  // Said where the rows would be: they are still on their way, or both sides
  // came to the same.
  const without =
    settled || deleting
      ? null
      : takeApart === 'loading'
        ? 'Wird geladen.'
        : takeApart === 'failed'
          ? 'Die Angaben ließen sich nicht laden. Bitte die Seite neu laden.'
          : rows.length === 0
            ? 'Auf dem Gerät und im System steht inzwischen dasselbe.'
            : null

  async function decide(takeMine: boolean) {
    setWorking(true)
    setTrouble(null)

    try {
      if (takeMine) {
        // Judged as it would stand before anything is queued, by the rule
        // the server asks for a part of the structure (opengewerk#1072, in
        // `edit`): a curve that does not go with the protective device
        // somebody changed meanwhile is refused here with its sentence.
        const answers = many && apart(known?.[many.field])
        // Decided over what the card says the system holds. What came in since,
        // or comes in while this waits for its turn, nobody has seen: it is
        // not to be taken back without a word, and comes as a conflict of its
        // own. A field that a change made here still waits on goes on from that.
        const seen = Object.fromEntries(
          Object.keys(conflict.wanted)
            .filter((field) => sameValue(known?.[field] ?? null, confirmed?.[field] ?? null))
            .map((field) => [field, inSystem(field)]),
        )
        const again = deleting
          ? await client.remove(conflict.entity, conflict.recordId, judged ?? undefined)
          : await client.update(
              conflict.entity,
              conflict.recordId,
              { ...conflict.wanted, ...(answers && { [many.field]: answers.taken }) },
              undefined,
              // The answers are put together over what the device held here.
              { ...seen, ...(answers && { [many.field]: known?.[many.field] }) },
            )

        if (again.outcome === 'refused') {
          // It can be refused a second time, and then the device's version
          // simply cannot stand. Saying so and leaving the conflict open beats
          // marking it decided when nothing was decided.
          // A deletion is held back by any change since the card came up, also
          // by one of whoever decides here, and goes through the next time.
          setTrouble(
            deleting && again.reason === 'changed_elsewhere'
              ? 'Der Eintrag wurde geändert, seit diese Karte dasteht. Zum Löschen bitte noch einmal übernehmen.'
              : refusalFor(again),
          )
          setJudged(client.get(conflict.entity, conflict.recordId))

          return
        }
      }

      await client.resolveConflict(conflict.id)
    } catch {
      setTrouble('Die Entscheidung ließ sich nicht übertragen. Ohne Verbindung geht das nicht.')
    } finally {
      setWorking(false)
    }
  }

  async function takeWay(chosen: string) {
    if (!way) {
      return
    }

    setWorking(true)
    setTrouble(null)

    try {
      const result = await way.take(client, conflicts, chosen)

      if (result.outcome === 'refused') {
        setTrouble(result.message)

        return
      }

      onMade(result.summary)

      // Closed only after what the way made exists, and each conflict of the
      // group with it. Without a connection they stay open, and closing them
      // later with "Stand im System behalten" makes nothing a second time.
      try {
        for (const other of conflicts) {
          if (way.groupOf(client, other) === chosen) {
            await client.resolveConflict(other.id)
          }
        }
      } catch {
        setTrouble(way.stillOpen)
      }
    } finally {
      setWorking(false)
    }
  }

  // A deletion of what is not to be seen has nothing left to decide either.
  if (withheld(conflict) || (deletes && !deleting)) {
    const recorded = `Erfasst ${moment(conflict.recordedAt)} ${madeOn(conflict, client.deviceId)}.`

    if (entry === 'office') {
      return (
        <ConflictFrame
          kind={words.entityLabel(conflict.entity)}
          title="Nicht mehr sichtbar"
          reason={null}
        >
          <p className="text-[14px] leading-[1.5] text-ink">{withheldText}</p>
          <p className="text-[13px] text-ink-faint">{recorded}</p>
          {trouble ? (
            <p role="alert" className="text-body font-semibold text-conflict">
              {trouble}
            </p>
          ) : null}
          <div className="flex flex-wrap gap-2">
            <Button tone="primary" disabled={working} onClick={() => void decide(false)}>
              Schließen
            </Button>
          </div>
        </ConflictFrame>
      )
    }

    return (
      <SiteConflictFrame
        kind={words.entityLabel(conflict.entity)}
        title="Nicht mehr sichtbar"
        reason={null}
      >
        <p className="text-[17px] leading-[1.45]">{withheldText}</p>
        <p className="numeric text-[14px] text-ink-faint">{recorded}</p>
        {trouble ? (
          <p role="alert" className="text-[16px] font-semibold text-conflict">
            {trouble}
          </p>
        ) : null}
        <div className="mt-1.5 flex flex-col gap-2">
          <Button
            tone="dark"
            wide
            height={56}
            disabled={working}
            onClick={() => void decide(false)}
          >
            Schließen
          </Button>
        </div>
      </SiteConflictFrame>
    )
  }

  const buttons = (
    <div className="flex flex-wrap gap-2">
      {settled ? (
        <Button
          tone="primary"
          disabled={working}
          onClick={() => {
            void decide(false)
          }}
        >
          Verstanden
        </Button>
      ) : (
        <>
          {way && group !== null ? (
            <Button
              tone="primary"
              disabled={working}
              onClick={() => {
                void takeWay(group)
              }}
            >
              {way.action}
            </Button>
          ) : (
            <Button
              tone="primary"
              disabled={working || unread}
              onClick={() => {
                void decide(true)
              }}
            >
              Fassung vom Gerät übernehmen
            </Button>
          )}
          <Button
            tone="secondary"
            disabled={working}
            onClick={() => {
              void decide(false)
            }}
          >
            Stand im System behalten
          </Button>
        </>
      )}
    </div>
  )

  if (entry === 'office') {
    const name = words.titleOf(conflict.entity, record)

    return (
      <ConflictFrame
        kind={words.entityLabel(conflict.entity)}
        title={name}
        reason={reasonText(conflict)}
      >
        {settled ? (
          <p className="text-[14px] leading-[1.5] text-ink">{settled}</p>
        ) : deleting ? (
          <p className="text-[14px] leading-[1.5] text-ink">
            Das Gerät wollte den Eintrag löschen.
          </p>
        ) : without !== null ? (
          <p className="text-[14px] leading-[1.5] text-ink">{without}</p>
        ) : onlyOnDevice ? (
          <TablePanel
            caption={`Was das Gerät an ${name} schreiben wollte`}
            cards={rows.map((row) => ({
              key: row.key,
              title: row.label,
              sub: `Auf dem Gerät: ${row.wanted}`,
            }))}
          >
            <thead>
              <tr>
                <Column className="w-[160px]">Feld</Column>
                <Column>Auf dem Gerät</Column>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.key}>
                  <FieldName>{row.label}</FieldName>
                  <Cell className="font-semibold">{row.wanted}</Cell>
                </tr>
              ))}
            </tbody>
          </TablePanel>
        ) : (
          <TablePanel
            caption={`Die beiden Stände von ${name}`}
            cards={rows.map((row) => ({
              key: row.key,
              title: row.label,
              sub: (
                <>
                  <span className="block">{`Auf dem Gerät: ${row.wanted}`}</span>
                  <span className="block">{`Im System: ${row.found}`}</span>
                  <span className="block">{`Das Gerät sah: ${row.seen}`}</span>
                </>
              ),
            }))}
          >
            <thead>
              <tr>
                <Column className="w-[160px]">Feld</Column>
                <Column>Auf dem Gerät</Column>
                <Column>Im System</Column>
                <Column>Das Gerät sah</Column>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.key}>
                  <FieldName>{row.label}</FieldName>
                  <Cell className="font-semibold">{row.wanted}</Cell>
                  <Cell className="font-semibold">{row.found}</Cell>
                  <Cell>{row.seen}</Cell>
                </tr>
              ))}
            </tbody>
          </TablePanel>
        )}

        {way && group !== null ? (
          <p className="text-[14px] leading-[1.5] text-ink">{way.explanation}</p>
        ) : null}

        <p className="text-[13px] text-ink-faint">
          {`Erfasst ${moment(conflict.recordedAt)} ${madeOn(conflict, client.deviceId)}.`}
        </p>

        {trouble ? (
          <p role="alert" className="text-body font-semibold text-conflict">
            {trouble}
          </p>
        ) : null}

        {buttons}
      </ConflictFrame>
    )
  }

  const siteButtons = (
    <div className="mt-1.5 flex flex-col gap-2">
      {settled ? (
        <Button tone="dark" wide height={56} disabled={working} onClick={() => void decide(false)}>
          Verstanden
        </Button>
      ) : (
        <>
          {way && group !== null ? (
            <Button
              tone="dark"
              wide
              height={56}
              disabled={working}
              onClick={() => void takeWay(group)}
            >
              {way.action}
            </Button>
          ) : (
            <Button
              tone="dark"
              wide
              height={56}
              disabled={working || unread}
              onClick={() => void decide(true)}
            >
              Fassung vom Gerät übernehmen
            </Button>
          )}
          <Button wide height={56} disabled={working} onClick={() => void decide(false)}>
            Stand im System behalten
          </Button>
        </>
      )}
    </div>
  )

  // On site the card of the board "Konflikte": a red frame, the record in a
  // red head with what happened, then each field with the two versions one
  // over the other, which a phone has room for where a table has none.
  return (
    <SiteConflictFrame
      kind={words.entityLabel(conflict.entity)}
      title={words.titleOf(conflict.entity, record)}
      reason={reasonText(conflict)}
    >
      {settled ? (
        <p className="text-[17px] leading-[1.45]">{settled}</p>
      ) : deleting ? (
        <p className="text-[17px] leading-[1.45]">Das Gerät wollte den Eintrag löschen.</p>
      ) : without !== null ? (
        <p className="text-[17px] leading-[1.45]">{without}</p>
      ) : (
        rows.map((row) => (
          <div key={row.key} className="flex flex-col gap-2">
            <SiteFieldHead>{`Feld: ${row.label}`}</SiteFieldHead>
            <SiteVersion icon={Smartphone} head="Auf dem Gerät">
              {row.wanted}
            </SiteVersion>
            {onlyOnDevice ? null : (
              <>
                <SiteVersion icon={Server} head="Im System">
                  {row.found}
                </SiteVersion>
                <p className="text-[15px] text-ink-muted">{`Das Gerät sah: ${row.seen}`}</p>
              </>
            )}
          </div>
        ))
      )}

      {way && group !== null ? (
        <p className="text-[16px] leading-[1.45]">{way.explanation}</p>
      ) : null}

      <p className="numeric text-[14px] text-ink-faint">
        {`Erfasst ${moment(conflict.recordedAt)} ${madeOn(conflict, client.deviceId)}.`}
      </p>

      {trouble ? (
        <p role="alert" className="text-[16px] font-semibold text-conflict">
          {trouble}
        </p>
      ) : null}

      {siteButtons}
    </SiteConflictFrame>
  )
}

/**
 * The frame of a decision in the entry it stands in, for a card an
 * application draws itself (`ownDecision`): the kind of record in small
 * capitals, the name of the one it is about, what there is to decide, and
 * under them whatever the application puts there. The card of the foundation
 * stands in the same frame, so a list of both reads as one.
 */
export function DecisionFrame(props: {
  readonly kind: string
  readonly title: string
  /** Why it is a conflict; none for one whose record the person no longer sees (#697). */
  readonly reason: string | null
  readonly children: ReactNode
}) {
  const Frame = useEntry() === 'office' ? ConflictFrame : SiteConflictFrame

  return <Frame {...props} />
}

/** Small capitals over a field of a conflict on site: "Feld: Bezeichnung". */
function SiteFieldHead({ children }: { readonly children: string }) {
  return (
    <p className="font-condensed text-[13px] font-semibold tracking-[1.1px] text-ink-faint uppercase">
      {children}
    </p>
  )
}

/** One version of a field, on the device or in the system, in a box of its own. */
function SiteVersion({
  icon: Icon,
  head,
  children,
}: {
  readonly icon: LucideIcon
  readonly head: string
  readonly children: string
}) {
  return (
    <div className="rounded-[6px] border border-line bg-ground px-3 py-2.5">
      <p className="flex items-center gap-1.5 font-condensed text-[14px] font-semibold tracking-[1px] text-ink-faint uppercase">
        <Icon size={15} strokeWidth={2.2} aria-hidden="true" />
        {head}
      </p>
      <p className="mt-1 text-[18px] leading-[1.3] font-bold [overflow-wrap:anywhere]">
        {children}
      </p>
    </div>
  )
}

/**
 * A conflict on site, `konflikte()` of the canvas: 2 pixels of red around it,
 * the kind in small capitals and the name in red in a pale red head, the
 * reason under it.
 */
function SiteConflictFrame({
  kind,
  title,
  reason,
  children,
}: {
  readonly kind: string
  readonly title: string
  /** Why it is a conflict; none for one whose record the person no longer sees (#697). */
  readonly reason: string | null
  readonly children: ReactNode
}) {
  const heading = useId()

  return (
    <section
      aria-labelledby={heading}
      className="overflow-clip rounded-[6px] border-2 border-conflict bg-surface [--surface-here:var(--color-surface)]"
    >
      <div className="bg-conflict-fill px-3.5 py-3">
        <SiteFieldHead>{kind}</SiteFieldHead>
        <h2
          id={heading}
          className="mt-0.5 text-[20px] font-bold text-conflict [overflow-wrap:anywhere]"
        >
          {title}
        </h2>
        {reason === null ? null : (
          <p className="mt-1 text-[16px] leading-[1.4] text-conflict-ink">{reason}</p>
        )}
      </div>
      <div className="flex flex-col gap-2 px-3.5 py-3">{children}</div>
    </section>
  )
}

/**
 * An operation the server refused outright, and the decision it leaves.
 *
 * Nothing to weigh against anything: nobody else changed the record, the
 * operation is wrong in itself, and the server has said why. What a person
 * can do is let it go on this device, so that the rest of the outbox gets out,
 * or send it again when the reason is gone, a right that was missing and has
 * been given since. Correcting it is not on offer: an entry already queued
 * cannot be changed, only followed by another one (#120).
 */
function RefusedCard({ refused }: { readonly refused: RefusedOperation }) {
  const client = useSync()
  const { records: words } = useApplication()
  const [working, setWorking] = useState(false)
  const { operation, message } = refused
  const title = words.titleOf(operation.entity, client.get(operation.entity, operation.recordId))
  const creating = operation.kind === 'create'
  const entry = useEntry()

  async function act(work: () => Promise<void>) {
    setWorking(true)

    try {
      await work()
    } finally {
      setWorking(false)
    }
  }

  const explanation = creating
    ? 'Der Server nimmt diesen Eintrag nicht an, und bis er entschieden ist, geht nichts ' +
      'hinaus, was danach auf diesem Gerät erfasst wurde. Verwerfen nimmt ihn samt den ' +
      'späteren Änderungen an ihm von diesem Gerät; im System war er nie.'
    : 'Der Server nimmt diese Änderung nicht an, und bis sie entschieden ist, geht nichts ' +
      'hinaus, was danach auf diesem Gerät erfasst wurde. Verwerfen nimmt sie von diesem ' +
      'Gerät; im System bleibt der Eintrag, wie er ist.'
  const actions = (
    <div className="flex flex-wrap gap-2">
      <Button
        tone="primary"
        disabled={working}
        onClick={() => {
          void act(() => client.discard(operation.id))
        }}
      >
        {creating ? 'Eintrag verwerfen' : 'Änderung verwerfen'}
      </Button>
      <Button
        tone="secondary"
        disabled={working}
        onClick={() => {
          void act(() => client.synchronise())
        }}
      >
        Erneut senden
      </Button>
    </div>
  )

  if (entry === 'office') {
    return (
      <RefusedFrame kind={words.entityLabel(operation.entity)} title={title}>
        <p className="text-[14px] font-semibold text-conflict">{message}</p>
        <p className="text-[14px] leading-[1.5] text-ink">{explanation}</p>
        {operation.kind === 'delete' ? (
          <p className="text-[14px] leading-[1.5] text-ink">
            Das Gerät wollte den Eintrag löschen.
          </p>
        ) : (
          <TablePanel
            caption={`Was das Gerät an ${title} schreiben wollte`}
            cards={operation.patches.map((patch) => ({
              key: patch.field,
              title: words.fieldLabel(patch.field),
              sub: `Auf dem Gerät: ${shown(words, patch.field, patch.to)}`,
            }))}
          >
            <thead>
              <tr>
                <Column className="w-[160px]">Feld</Column>
                <Column>Auf dem Gerät</Column>
              </tr>
            </thead>
            <tbody>
              {operation.patches.map((patch) => (
                <tr key={patch.field}>
                  <FieldName>{words.fieldLabel(patch.field)}</FieldName>
                  <Cell>{shown(words, patch.field, patch.to)}</Cell>
                </tr>
              ))}
            </tbody>
          </TablePanel>
        )}
        <p className="text-[13px] text-ink-faint">
          {`Erfasst ${moment(operation.recordedAt)} auf diesem Gerät. Erneut senden hilft nur, ` +
            'wenn der Grund inzwischen behoben ist, etwa ein Recht, das gefehlt hat.'}
        </p>
        {actions}
      </RefusedFrame>
    )
  }

  // On site a plain card with the kind over the name and the reason in red,
  // as the office has it, at the size of the site.
  return (
    <Panel>
      <div className="flex flex-col gap-2">
        <div>
          <SiteFieldHead>{words.entityLabel(operation.entity)}</SiteFieldHead>
          <h2 className="mt-0.5 text-[20px] font-bold [overflow-wrap:anywhere]">{title}</h2>
          <p className="mt-1 text-[16px] font-semibold text-conflict">{message}</p>
        </div>
        <p className="text-[16px] leading-[1.45]">{explanation}</p>
        {operation.kind === 'delete' ? (
          <p className="text-[16px] leading-[1.45]">Das Gerät wollte den Eintrag löschen.</p>
        ) : (
          operation.patches.map((patch) => (
            <div key={patch.field} className="flex flex-col gap-2">
              <SiteFieldHead>{`Feld: ${words.fieldLabel(patch.field)}`}</SiteFieldHead>
              <SiteVersion icon={Smartphone} head="Auf dem Gerät">
                {shown(words, patch.field, patch.to)}
              </SiteVersion>
            </div>
          ))
        )}
        <p className="numeric text-[14px] text-ink-faint">
          {`Erfasst ${moment(operation.recordedAt)} auf diesem Gerät. Erneut senden hilft nur, ` +
            'wenn der Grund inzwischen behoben ist, etwa ein Recht, das gefehlt hat.'}
        </p>
        <div className="mt-1.5 flex flex-col gap-2">
          <Button
            tone="dark"
            wide
            height={56}
            disabled={working}
            onClick={() => {
              void act(() => client.discard(operation.id))
            }}
          >
            {creating ? 'Eintrag verwerfen' : 'Änderung verwerfen'}
          </Button>
          <Button
            wide
            height={56}
            disabled={working}
            onClick={() => {
              void act(() => client.synchronise())
            }}
          >
            Erneut senden
          </Button>
        </div>
      </div>
    </Panel>
  )
}

/**
 * An entry the server refused, in the office: a plain card with the kind of
 * record in small capitals over its name.
 */
function RefusedFrame({
  kind,
  title,
  children,
}: {
  readonly kind: string
  readonly title: string
  readonly children: ReactNode
}) {
  const heading = useId()

  return (
    <section
      aria-labelledby={heading}
      className="flex min-w-0 flex-col gap-2.5 rounded-[6px] border border-line bg-surface px-4 py-3.5 [--surface-here:var(--color-surface)]"
    >
      <div>
        <p className="font-condensed text-[12px] font-semibold tracking-[1.1px] text-ink-faint uppercase">
          {kind}
        </p>
        <h2 id={heading} className="text-[15px] font-semibold [overflow-wrap:anywhere]">
          {title}
        </h2>
      </div>
      {children}
    </section>
  )
}

/**
 * How much waits for nobody, as the strip, the state and the card say it:
 * "3 Änderungen und 1 Datei". Empty when nothing does.
 */
export function unownedSummary(unowned: UnownedChanges): string {
  const parts = [
    unowned.operations.length === 0
      ? null
      : unowned.operations.length === 1
        ? '1 Änderung'
        : `${String(unowned.operations.length)} Änderungen`,
    unowned.files.length === 0
      ? null
      : unowned.files.length === 1
        ? '1 Datei'
        : `${String(unowned.files.length)} Dateien`,
  ].filter((part): part is string => part !== null)

  return parts.join(' und ')
}

/** "wartet" for one change or file, "warten" for more. */
export function unownedVerb(unowned: UnownedChanges): string {
  return unowned.operations.length + unowned.files.length === 1 ? 'wartet' : 'warten'
}

/** Whether anything waits for nobody. */
export function hasUnowned(unowned: UnownedChanges): boolean {
  return unowned.operations.length > 0 || unowned.files.length > 0
}

const unownedKind = 'Aus einer früheren Fassung'

const unownedExplanation =
  'Erfasst auf diesem Gerät, bevor es zu jeder Änderung festhielt, wer sie erfasst hat, und nie ' +
  'gesendet. Hinaus gehen sie erst, wenn die angemeldete Person bestätigt, sie erfasst zu haben, ' +
  'und dann unter ihrem Namen und mit ihren Rechten.'

const unownedAfter =
  'Wer sie erfasst hat, findet sie nach der eigenen Anmeldung auf diesem Gerät hier. Verwerfen ' +
  'nimmt sie von diesem Gerät; im System waren sie nie.'

/**
 * The record a change is about, as far as the device can tell: what it holds
 * of it, with what the change writes laid over it. A record the change
 * creates is nowhere else, and after a pull for another account the device
 * holds none of the others either.
 */
function recordOf(client: SyncClient, operation: Operation): RecordState {
  return {
    ...(client.get(operation.entity, operation.recordId) ?? {}),
    ...Object.fromEntries(operation.patches.map((patch) => [patch.field, patch.to])),
  }
}

/** What a change does, in a word or the fields it writes. */
function changeOf(words: RecordWords, operation: Operation): string {
  if (operation.kind === 'create') {
    return 'Angelegt'
  }

  if (operation.kind === 'delete') {
    return 'Gelöscht'
  }

  const fields = operation.patches.map((patch) => words.fieldLabel(patch.field))

  return fields.length === 0 ? 'Geändert' : fields.join(', ')
}

/** "Foto" for a picture, "Datei" for anything else. */
function fileKind(file: WaitingFile): string {
  return isPicture(file.mediaType) ? 'Foto' : 'Datei'
}

/**
 * The picture of a file that waits, from the device. A picture only: a file
 * of another kind, or one the device cannot read, gets a symbol.
 */
function WaitingFilePreview({
  file,
  size,
}: {
  readonly file: WaitingFile
  readonly size: 'S' | 'L'
}) {
  const client = useSync()
  const [shown, setShown] = useState<{ readonly hash: string; readonly href: string } | null>(null)
  const picture = isPicture(file.mediaType)

  useEffect(() => {
    if (!picture) {
      return
    }

    let live = true
    let made: string | null = null

    void client
      .readFile(file.sha256)
      .then((stored) => {
        if (!stored || !live) {
          return
        }

        made = URL.createObjectURL(new Blob([stored.bytes], { type: stored.mediaType }))
        setShown({ hash: file.sha256, href: made })
      })
      .catch(() => {
        // A store taken over in another tab says so at the next exchange;
        // here the symbol stays.
      })

    return () => {
      live = false

      if (made) {
        URL.revokeObjectURL(made)
      }
    }
  }, [client, file.sha256, picture])

  // On site the board's 88 by 66, in the office 96 by 72.
  const box = size === 'L' ? 'h-[72px] w-[96px]' : 'h-[66px] w-[88px]'
  const Icon = picture ? ImageIcon : FileText

  return shown && shown.hash === file.sha256 ? (
    <img
      src={shown.href}
      alt=""
      className={`${box} shrink-0 rounded-[4px] border border-line object-cover`}
    />
  ) : (
    <div
      className={`${box} flex shrink-0 items-center justify-center rounded-[4px] border border-line bg-surface-sunken text-ink-faint`}
    >
      <Icon size={26} strokeWidth={1.8} aria-hidden="true" />
    </div>
  )
}

/**
 * What waits on this device for nobody: changes and files queued before the
 * device recorded whose they are, by a version before that. Nobody sends
 * them on their own. Whoever is signed in and made them says so, and they go
 * out under that name; or somebody lets them go, as signing out would. The
 * boards "Abgleich mit Änderungen ohne Person" and "Konflikte mit Änderungen
 * ohne Person".
 */
function UnownedCard({ unowned }: { readonly unowned: UnownedChanges }) {
  const client = useSync()
  const { records: words } = useApplication()
  const entry = useEntry()
  const [working, setWorking] = useState(false)
  const [failed, setFailed] = useState(false)
  const title = `${unownedSummary(unowned)} ohne Person`

  // A store that could not be read leaves everything as it was (`adoptUnowned`),
  // and the same button takes it on again.
  async function act(work: () => Promise<void>) {
    setWorking(true)
    setFailed(false)

    try {
      await work()
    } catch {
      setFailed(true)
    } finally {
      setWorking(false)
    }
  }

  const failure = failed ? (
    <p role="alert" className="text-[14px] font-semibold text-conflict">
      Die Ablage auf diesem Gerät ließ sich gerade nicht lesen. Bitte erneut versuchen.
    </p>
  ) : null

  const changes = unowned.operations.map((operation) => ({
    key: operation.id,
    kind: words.entityLabel(operation.entity),
    title: words.titleOf(operation.entity, recordOf(client, operation)),
    change: changeOf(words, operation),
    when: moment(operation.recordedAt),
  }))
  const files = unowned.files.map((file) => ({
    file,
    kind: fileKind(file),
    when: `Erfasst ${moment(new Date(file.since))}`,
  }))
  const adopt = () => {
    void act(() => client.adoptUnowned())
  }
  const discard = () => {
    void act(() => client.discardUnowned())
  }

  if (entry === 'office') {
    return (
      <RefusedFrame kind={unownedKind} title={title}>
        <p className="text-[14px] leading-[1.5] text-ink">{unownedExplanation}</p>
        {changes.length > 0 ? (
          <TablePanel
            caption="Was auf diesem Gerät ohne Person wartet"
            cards={changes.map((each) => ({
              key: each.key,
              title: each.title,
              sub: `${each.kind} · ${each.change} · ${each.when}`,
            }))}
          >
            <thead>
              <tr>
                <Column className="w-[110px]">Art</Column>
                <Column>Eintrag</Column>
                <Column className="w-[110px]">Änderung</Column>
                <Column className="w-[150px]">Erfasst</Column>
              </tr>
            </thead>
            <tbody>
              {changes.map((each) => (
                <tr key={each.key}>
                  <FieldName>{each.kind}</FieldName>
                  <Cell>{each.title}</Cell>
                  <Cell>{each.change}</Cell>
                  <Cell className="numeric">{each.when}</Cell>
                </tr>
              ))}
            </tbody>
          </TablePanel>
        ) : null}
        {files.length > 0 ? (
          <ul aria-label="Dateien ohne Person" className="flex flex-wrap gap-x-6 gap-y-3">
            {files.map((each) => (
              <li key={each.file.sha256} className="flex items-center gap-3">
                <WaitingFilePreview file={each.file} size="L" />
                <div>
                  <p className="text-[14px] font-semibold">{each.kind}</p>
                  <p className="numeric text-[13px] text-ink-faint">{each.when}</p>
                </div>
              </li>
            ))}
          </ul>
        ) : null}
        <p className="text-[13px] text-ink-faint">{unownedAfter}</p>
        {failure}
        <div className="flex flex-wrap gap-2">
          <Button tone="primary" disabled={working} onClick={adopt}>
            Das sind meine, senden
          </Button>
          <Button tone="secondary" disabled={working} onClick={discard}>
            Verwerfen
          </Button>
        </div>
      </RefusedFrame>
    )
  }

  return (
    <Panel>
      <section aria-label={title} className="flex flex-col gap-2.5">
        <div>
          <SiteFieldHead>{unownedKind}</SiteFieldHead>
          <h2 className="mt-0.5 text-[20px] font-bold [overflow-wrap:anywhere]">{title}</h2>
        </div>
        <p className="text-[16px] leading-[1.45]">{unownedExplanation}</p>
        <ul aria-label="Was auf diesem Gerät ohne Person wartet">
          {changes.map((each) => (
            <li key={each.key} className="border-t border-line py-2.5">
              <SiteFieldHead>{each.kind}</SiteFieldHead>
              <p className="mt-0.5 text-[17px] leading-[1.3] font-semibold [overflow-wrap:anywhere]">
                {each.title}
              </p>
              <p className="numeric mt-0.5 text-[15px] text-ink-muted">{`${each.change}, ${each.when}`}</p>
            </li>
          ))}
          {files.map((each) => (
            <li
              key={each.file.sha256}
              className="flex items-center gap-3 border-t border-line py-2.5"
            >
              <WaitingFilePreview file={each.file} size="S" />
              <div>
                <p className="text-[17px] leading-[1.3] font-semibold">{each.kind}</p>
                <p className="numeric text-[15px] text-ink-muted">{each.when}</p>
              </div>
            </li>
          ))}
        </ul>
        <p className="text-[14px] leading-[1.45] text-ink-faint">{unownedAfter}</p>
        {failure}
        <div className="mt-1.5 flex flex-col gap-2">
          <Button tone="dark" wide height={56} disabled={working} onClick={adopt}>
            Das sind meine, senden
          </Button>
          <Button wide height={56} disabled={working} onClick={discard}>
            Verwerfen
          </Button>
        </div>
      </section>
    </Panel>
  )
}

/** The sentence for a list with nothing in it. */
export function NothingToDecide() {
  return (
    <p className="text-body">
      Nichts zu entscheiden. Änderungen von zwei Geräten sind hier gelandet, wenn beide dasselbe
      Feld angefasst haben.
    </p>
  )
}

/**
 * What is to decide, in the order it has to be decided: first the entry the
 * outbox is stuck on, then the conflicts. What another way out made is said
 * once it exists: the conflict that led to it is gone from the list, and
 * without this it would appear somewhere else with nobody told where.
 */
export function useDecisions(): {
  readonly made: ReactNode
  readonly cards: ReactNode
  readonly empty: boolean
} {
  const { conflicts, refused, unowned } = useSyncStatus()
  const words = useApplication().records
  const way = words.otherWay
  const [made, setMade] = useState<readonly string[]>([])

  return {
    made:
      way && made.length > 0 ? (
        <Card label={way.madeLabel} tone="sunken">
          <ul role="status" className="flex flex-col gap-1 text-body">
            {made.map((summary) => (
              <li key={summary}>{way.made(summary)}</li>
            ))}
          </ul>
        </Card>
      ) : null,
    cards: (
      <>
        {refused ? <RefusedCard key={refused.operation.id} refused={refused} /> : null}
        {conflicts.map((conflict) => {
          // The application first: its own card, or no card for a conflict
          // that is decided with another one.
          const own = words.ownDecision?.(conflict, conflicts)

          if (own === null) {
            return null
          }

          return own === undefined ? (
            <ConflictCard
              key={conflict.id}
              conflict={conflict}
              onMade={(summary) => {
                setMade((before) => [...before, summary])
              }}
            />
          ) : (
            <Fragment key={conflict.id}>{own}</Fragment>
          )
        })}
        {hasUnowned(unowned) ? <UnownedCard unowned={unowned} /> : null}
      </>
    ),
    empty: conflicts.length === 0 && !refused && !hasUnowned(unowned),
  }
}
