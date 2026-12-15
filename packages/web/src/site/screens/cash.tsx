import { cashNoteProblem, type RecordState } from '@opengewerk/domain'
import { Button, Field, Panel } from '@opengewerk/platform-web'
import { euros, parseEuros } from '@opengewerk/platform-web/format'
import { SiteActionBar, SiteScreen, SiteText, SiteTrouble } from '@opengewerk/platform-web/site'
import {
  refusalFor,
  RequestRefused,
  text,
  useRecord,
  useRelated,
  useSync,
} from '@opengewerk/platform-web/sync'
import { useNavigate, useParams } from '@tanstack/react-router'
import { Check, Euro, Trash2 } from 'lucide-react'
import { type FormEvent, useId, useState } from 'react'

import { berlinMoment } from '../../app/appointments.js'
import { useAuthorName } from '../../app/defects.js'
import { useMay } from '../../app/queries.js'
import { usePeople } from '../../app/tasks.js'
import { removeCashNote } from '../../session/cash-book.js'
import { SiteHeader } from '../header.js'

/**
 * Cash a customer paid at the job (#336, decided by Moritz on 14.12.2026), as
 * the boards "Auftrag, Barzahlung" and "Barzahlung vermerken" draw it: the
 * technician notes the amount; the note books nothing and stands in the
 * office as "Beim Monteur" until the money is handed over, which only the
 * office does. Its author removes it with a connection while the office has
 * not taken it.
 */

const handOver =
  'Das Geld geben Sie im Büro ab. Bis dahin steht es dort als „beim Monteur“, ins Kassenbuch kommt es mit der Übergabe.'

function cashPath(jobId: string): string {
  return `/auftraege/${jobId}/barzahlung`
}

function momentOf(value: unknown): string {
  const at = new Date(String(value))

  return Number.isNaN(at.getTime()) ? '' : berlinMoment(at)
}

/**
 * The notes removed on the server while the app runs: gone from every card at
 * once, also one opened again after a sync that did not come through. The
 * next sync brings the copy on the device up to date, and a new start of the
 * app syncs before it shows anything.
 */
const removedOnServer = new Set<string>()

/** Forgets the notes removed while the app ran, as a new start of the app does. */
export function forgetRemovedCashNotes(): void {
  removedOnServer.clear()
}

/** The card "Barzahlung" at a job: the cash noted here, and the way to note it. */
export function JobCashNotes({ job }: { readonly job: RecordState }) {
  const jobId = String(job['id'])
  const client = useSync()
  const writes = useMay('job.progress')
  const navigate = useNavigate()
  const author = useAuthorName()
  const { me } = usePeople()
  // Counted only to draw the card again once a note is removed.
  const [, setRemovedCount] = useState(0)
  const notes = useRelated('cash_notes', 'jobId', jobId).filter(
    (note) =>
      (note['deletedAt'] === null || note['deletedAt'] === undefined) &&
      !removedOnServer.has(String(note['id'])),
  )
  const [removing, setRemoving] = useState<string | null>(null)
  const [trouble, setTrouble] = useState<string | null>(null)

  if (!writes && notes.length === 0) {
    return null
  }

  async function remove(id: string) {
    setRemoving(id)
    setTrouble(null)

    try {
      await removeCashNote(id)
    } catch (error) {
      setTrouble(
        error instanceof RequestRefused && error.message !== ''
          ? error.message
          : 'Entfernen geht nur mit Verbindung. Bitte später noch einmal.',
      )
      setRemoving(null)

      return
    }

    // Removed on the server: gone here too, whatever the sync after it does.
    // A sync that fails now brings the device up to date the next time.
    removedOnServer.add(id)
    setRemovedCount((count) => count + 1)
    setRemoving(null)

    try {
      await client.synchronise()
    } catch {
      // Nothing to say: the note is removed, and the next sync tells the device.
    }
  }

  return (
    <Panel title="Barzahlung">
      <div className="flex flex-col gap-2">
        {notes.map((note) => {
          const id = String(note['id'])
          const taken = note['takenAt'] !== null && note['takenAt'] !== undefined
          const pending = client.isPending('cash_notes', id)
          const own =
            note['createdBy'] === undefined ||
            note['createdBy'] === null ||
            note['createdBy'] === me

          return (
            <div key={id} className="border-b border-row py-[9px]">
              <div className="numeric text-[17px] font-semibold">
                {`${euros(Number(note['amountCents']))} bar erhalten`}
              </div>
              <div className="mt-[3px] text-[15px] text-ink-muted">
                {`${author(note['createdBy'])}, ${momentOf(note['receivedAt'])}, ${
                  taken
                    ? 'vom Büro entgegengenommen'
                    : pending
                      ? 'wartet auf Netz'
                      : 'noch nicht abgegeben'
                }`}
              </div>
              {writes && own && !taken && !pending ? (
                <div className="mt-2">
                  <Button
                    height={44}
                    icon={Trash2}
                    disabled={removing !== null}
                    onClick={() => {
                      void remove(id)
                    }}
                  >
                    Vermerk entfernen
                  </Button>
                </div>
              ) : null}
            </div>
          )
        })}
        {trouble ? <SiteTrouble>{trouble}</SiteTrouble> : null}
        {writes ? (
          <Button
            wide
            height={48}
            icon={Euro}
            onClick={() => {
              void navigate({ to: cashPath(jobId) })
            }}
          >
            Barzahlung vermerken
          </Button>
        ) : null}
        <SiteText muted size={15}>
          {handOver}
        </SiteText>
      </div>
    </Panel>
  )
}

/**
 * Noting cash, the board "Barzahlung vermerken": the amount and nothing else;
 * the moment is the device's, the person the server's.
 */
export function SiteCashNoteScreen() {
  const { jobId } = useParams({ strict: false }) as { jobId?: string }
  const client = useSync()
  const navigate = useNavigate()
  const job = useRecord('jobs', jobId)
  const [value, setValue] = useState('')
  const [problem, setProblem] = useState<string | undefined>(undefined)
  const [trouble, setTrouble] = useState<string | null>(null)
  const [working, setWorking] = useState(false)
  const formId = useId()

  if (!job || !jobId) {
    return (
      <SiteScreen>
        <SiteHeader title="Nicht gefunden" />
        <SiteText>
          Diesen Auftrag hat dieses Gerät nicht. Mit Verbindung holt der Abgleich ihn.
        </SiteText>
      </SiteScreen>
    )
  }

  function back() {
    void navigate({ to: `/auftraege/${String(jobId)}` })
  }

  async function save(event: FormEvent) {
    event.preventDefault()

    const amountCents = parseEuros(value)
    const wrong = cashNoteProblem(amountCents)

    if (wrong !== null) {
      setProblem(wrong)

      return
    }

    setProblem(undefined)
    setTrouble(null)
    setWorking(true)

    try {
      const made = await client.create('cash_notes', {
        jobId: String(jobId),
        amountCents,
        receivedAt: new Date().toISOString(),
      })

      if (made.outcome === 'refused') {
        setTrouble(refusalFor(made))

        return
      }

      back()
    } finally {
      setWorking(false)
    }
  }

  return (
    <SiteScreen gap={14}>
      <SiteHeader title="Barzahlung vermerken" sub={text(job, 'designation')} />

      <form
        id={formId}
        className="contents"
        onSubmit={(event) => {
          void save(event)
        }}
      >
        <Field
          label="Bar erhalten, in Euro"
          inputMode="decimal"
          numeric
          value={value}
          problem={problem}
          hint="Was der Kunde bar bezahlt hat. Auf welche Rechnung es kommt, legt das Büro bei der Übergabe fest."
          onChange={(event) => {
            setValue(event.target.value)
          }}
        />
      </form>

      <SiteText muted size={16}>
        Der Vermerk steht mit Ihrem Namen und der Uhrzeit am Auftrag. Das Büro sieht ihn, sobald das
        Gerät Netz hat.
      </SiteText>
      <SiteText muted size={16}>
        {handOver}
      </SiteText>

      {trouble ? <SiteTrouble>{trouble}</SiteTrouble> : null}

      <SiteActionBar>
        <Button wide className="flex-1 basis-0" disabled={working} onClick={back}>
          Abbrechen
        </Button>
        <Button
          type="submit"
          form={formId}
          tone="primary"
          wide
          icon={Check}
          className="flex-2 basis-0"
          disabled={working}
        >
          Vermerken
        </Button>
      </SiteActionBar>
    </SiteScreen>
  )
}
