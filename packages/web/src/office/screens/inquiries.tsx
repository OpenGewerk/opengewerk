import { inquiryStateLabel, type InquirySubject, inquiryTextProblem } from '@opengewerk/domain'
import { Button, Panel, Status, TextArea } from '@opengewerk/platform-web'
import { Empty, PageHead, Screen } from '@opengewerk/platform-web/office'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { MessageCircleQuestionMark } from 'lucide-react'
import { type FormEvent, useState } from 'react'

import { berlinMoment } from '../../app/appointments.js'
import { useMay } from '../../app/queries.js'
import {
  answerInquiry,
  ask,
  booksKey,
  closeInquiry,
  inquiries,
  inquiriesAbout,
  inquiriesKey,
  type Inquiry,
} from '../../session/books.js'
import { FromBefore, missing } from '../from-before.js'
import { sentenceOf } from './received-invoices.js'

/**
 * The questions about documents (#326): at the document they are about, and
 * all of them on a page of their own. The tax adviser asks, the business
 * answers, and whoever asked closes the question.
 */

/** How many of all the questions the server lists. */
const shownAtMost = 200

const tones = { open: 'waiting', answered: 'neutral', closed: 'done' } as const

/** Writes one thing and reads the questions afresh, also after a refusal. */
function useWriting() {
  const queries = useQueryClient()
  const [problem, setProblem] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  async function write(run: () => Promise<unknown>): Promise<boolean> {
    setBusy(true)
    setProblem(null)

    try {
      await run()

      return true
    } catch (error) {
      setProblem(sentenceOf(error))

      return false
    } finally {
      setBusy(false)
      void queries.invalidateQueries({ queryKey: inquiriesKey })
      void queries.invalidateQueries({ queryKey: booksKey })
    }
  }

  return { problem, setProblem, busy, write }
}

/**
 * What somebody has begun to write, by the question it belongs to. The page
 * holds it and not the question: with the filter, or once a list could not be
 * loaded, a question leaves the page and comes back, and its text with it.
 */
function useBegun() {
  const [texts, setTexts] = useState<Readonly<Record<string, string>>>({})
  const [underway, setUnderway] = useState(0)

  return {
    of: (id: string) => texts[id] ?? '',
    write: (id: string, text: string) => {
      setTexts((all) => ({ ...all, [id]: text }))
    },
    /** Whether something is on its way whose refusal is said at its question. */
    sending: underway > 0,
    async during<T>(run: Promise<T>): Promise<T> {
      setUnderway((count) => count + 1)

      try {
        return await run
      } finally {
        setUnderway((count) => count - 1)
      }
    },
  }
}

type Begun = ReturnType<typeof useBegun>

/** Of the question nobody has asked yet. */
const another = 'another'

/** One text and its button, for a question and for an answer. */
function Writing({
  label,
  action,
  body,
  onBody,
  held = false,
  onWrite,
}: {
  readonly label: string
  readonly action: string
  readonly body: string
  readonly onBody: (body: string) => void
  /** Whether nothing is sent just now, as something else about the question is on its way. */
  readonly held?: boolean
  readonly onWrite: (body: string) => Promise<unknown>
}) {
  const { problem, setProblem, busy: sending, write } = useWriting()
  const busy = sending || held

  function submit(event: FormEvent) {
    event.preventDefault()

    const missing = inquiryTextProblem(body)

    if (missing !== null) {
      setProblem(missing)

      return
    }

    void write(() => onWrite(body)).then((made) => {
      if (made) {
        onBody('')
      }
    })
  }

  return (
    <form className="flex flex-col gap-2" onSubmit={submit} noValidate>
      <TextArea
        label={label}
        rows={2}
        readOnly={busy}
        value={body}
        onChange={(event) => {
          onBody(event.target.value)
        }}
        {...(problem === null ? {} : { problem })}
      />
      <div>
        <Button type="submit" size="small" disabled={busy}>
          {action}
        </Button>
      </div>
    </form>
  )
}

function One({
  inquiry,
  linked,
  begun,
}: {
  readonly inquiry: Inquiry
  readonly linked: boolean
  readonly begun: Begun
}) {
  const { problem, busy, write } = useWriting()
  // Closed while an addition is on its way, the question would refuse it, and
  // the form with its text would be gone: one after the other, then.
  const [adding, setAdding] = useState(false)

  return (
    <article
      aria-label={`Rückfrage von ${inquiry.askedBy} zu ${inquiry.about}`}
      className="flex flex-col gap-2.5 border-t border-line pt-3 first:border-t-0 first:pt-0"
    >
      <div className="flex flex-wrap items-center gap-2 text-[13px] text-ink-muted">
        <Status tone={tones[inquiry.state]}>{inquiryStateLabel[inquiry.state]}</Status>
        {linked ? (
          <Link
            to={
              inquiry.subject === 'document'
                ? `/belege/${inquiry.subjectId}`
                : `/eingangsrechnungen/${inquiry.subjectId}`
            }
            className="font-semibold text-copper-text underline underline-offset-2"
          >
            {inquiry.about}
          </Link>
        ) : null}
        <span>{`${inquiry.askedBy}, ${berlinMoment(inquiry.askedAt)}`}</span>
      </div>
      <p className="m-0 whitespace-pre-line text-body">{inquiry.body}</p>
      {inquiry.answers.map((answer) => (
        <div key={answer.id} className="border-l-2 border-line pl-3">
          <p className="m-0 text-[13px] text-ink-muted">
            {`${answer.writtenBy}, ${berlinMoment(answer.writtenAt)}`}
          </p>
          <p className="m-0 whitespace-pre-line text-body">{answer.body}</p>
        </div>
      ))}
      {inquiry.state === 'closed' ? null : (
        <>
          <Writing
            label={inquiry.mine ? 'Nachtrag' : 'Antwort'}
            action={inquiry.mine ? 'Nachtrag senden' : 'Antworten'}
            body={begun.of(inquiry.id)}
            onBody={(body) => {
              begun.write(inquiry.id, body)
            }}
            held={busy}
            onWrite={(body) => {
              setAdding(true)

              return begun.during(answerInquiry(inquiry.id, body)).finally(() => {
                setAdding(false)
              })
            }}
          />
          {inquiry.closable ? (
            <div>
              <Button
                size="small"
                disabled={busy || adding}
                onClick={() => {
                  void write(() => begun.during(closeInquiry(inquiry.id)))
                }}
              >
                Als erledigt abschließen
              </Button>
            </div>
          ) : null}
        </>
      )}
      {problem === null ? null : (
        <p role="alert" className="m-0 text-[13px] font-semibold text-conflict">
          {problem}
        </p>
      )}
    </article>
  )
}

interface InquiryPanelProps {
  readonly subject: InquirySubject
  readonly id: string
  readonly quiet?: boolean
}

/**
 * The questions about one document, with the way to ask another. `quiet` for
 * the office, whose page has a button alone until there is one.
 */
export function InquiryPanel(props: InquiryPanelProps) {
  // One to a document: a question half written goes to none but its own.
  return <QuestionsAbout key={`${props.subject} ${props.id}`} {...props} />
}

function QuestionsAbout({ subject, id, quiet = false }: InquiryPanelProps) {
  const may = useMay('inquiry.write')
  const [asking, setAsking] = useState(false)
  const begun = useBegun()
  const asked = useQuery({
    queryKey: [...inquiriesKey, 'about', id],
    queryFn: () => inquiriesAbout(id),
    enabled: may,
  })

  if (!may) {
    return null
  }

  if (quiet && !asking && missing(asked)) {
    return (
      <p className="m-0 text-[13px] text-ink-muted">{`Rückfragen: ${sentenceOf(asked.error)}`}</p>
    )
  }

  if (quiet && !asking && (asked.data ?? []).length === 0) {
    return asked.data === undefined ? null : (
      <div>
        <Button
          size="small"
          icon={MessageCircleQuestionMark}
          onClick={() => {
            setAsking(true)
          }}
        >
          Rückfrage stellen
        </Button>
      </div>
    )
  }

  return (
    <Panel title="Rückfragen">
      <div className="flex flex-col gap-3">
        {missing(asked) ? (
          <p className="m-0 text-[13px] text-ink-muted">{sentenceOf(asked.error)}</p>
        ) : (
          <>
            <FromBefore asked={asked} />
            {asked.data?.map((inquiry) => (
              <One key={inquiry.id} inquiry={inquiry} linked={false} begun={begun} />
            ))}
            <Writing
              label="Neue Rückfrage"
              action="Rückfrage stellen"
              body={begun.of(another)}
              onBody={(body) => {
                begun.write(another, body)
              }}
              onWrite={(body) => ask(subject, id, body)}
            />
          </>
        )}
      </div>
    </Panel>
  )
}

export function InquiriesScreen() {
  const may = useMay('inquiry.write')
  const [show, setShow] = useState<'open' | 'all'>('open')
  const begun = useBegun()
  const asked = useQuery({
    queryKey: [...inquiriesKey, show],
    queryFn: () => inquiries(show),
    enabled: may,
  })

  return (
    <Screen>
      <PageHead
        title="Rückfragen"
        sub="Fragen zu Belegen, zum Beispiel von der Steuerkanzlei, und die Antworten darauf"
        actions={
          may ? (
            <Button
              aria-pressed={show === 'all'}
              disabled={begun.sending}
              onClick={() => {
                setShow(show === 'all' ? 'open' : 'all')
              }}
            >
              {show === 'all' ? 'Nur offene' : 'Auch erledigte'}
            </Button>
          ) : null
        }
      />
      {!may ? (
        <Empty>Rückfragen sehen Inhaber, Büro, Buchhaltung und Steuerberater.</Empty>
      ) : asked.data === undefined || missing(asked) ? (
        asked.isError ? (
          <Empty>{sentenceOf(asked.error)}</Empty>
        ) : (
          <p className="m-0 text-[13px] text-ink-muted">Wird geladen.</p>
        )
      ) : (
        <>
          <FromBefore asked={asked} />
          {asked.data.length === 0 ? (
            <Empty>
              {show === 'all'
                ? 'Es gibt noch keine Rückfrage. Gestellt wird sie am Beleg.'
                : 'Es ist keine Rückfrage offen.'}
            </Empty>
          ) : (
            <Panel title={show === 'all' ? 'Alle Rückfragen' : 'Offene Rückfragen'}>
              <div className="flex flex-col gap-3">
                {asked.data.map((inquiry) => (
                  <One key={inquiry.id} inquiry={inquiry} linked begun={begun} />
                ))}
                {show === 'open' || asked.data.length < shownAtMost ? null : (
                  <p className="m-0 text-[13px] text-ink-muted">
                    {`Gezeigt werden die letzten ${String(shownAtMost)}. Ältere stehen an ihrem Beleg.`}
                  </p>
                )}
              </div>
            </Panel>
          )}
        </>
      )}
    </Screen>
  )
}
