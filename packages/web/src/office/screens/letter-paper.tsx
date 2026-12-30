import {
  defaultLetterPaperLayout,
  followingPagesTopProblem,
  followingPagesTopRange,
  footerRaiseProblem,
  footerRaiseRange,
  largestLetterPaper,
  largestLetterPaperBytes,
  type LetterPaperLayout,
  letterPaperLayoutVersion,
  letterPaperMediaTypes,
  type LetterPaperPages,
  sameLetterPaperLayout,
  smallestLetterPaper,
} from '@opengewerk/domain'
import { Button, Choice, Confirm, Field, Panel } from '@opengewerk/platform-web'
import { readAnew, useFollowingDraft } from '@opengewerk/platform-web/session'
import { RequestRefused } from '@opengewerk/platform-web/sync'
import { useIsMutating, useMutation, useQueryClient } from '@tanstack/react-query'
import { Check, Eye, Upload } from 'lucide-react'
import { useRef, useState } from 'react'

import { UncheckedFiles } from '../../app/unchecked-files.js'
import { openWaitingTab, showInTab } from '../../app/waiting-tab.js'
import {
  changePaperLayout,
  decidePaper,
  letterheadKey,
  type LetterheadView,
  type LetterPaperView,
  paperAddress,
  previewPaper,
  uploadPaper,
} from '../../session/letterhead.js'

/**
 * What the changes of the letter paper run under. Not under the key of the
 * letterhead: its form would be held as if it were saved itself.
 */
const paperWrite = ['letter-paper'] as const

const largestInMegabytes = String(largestLetterPaperBytes / 1_000_000)

function saidWhy(error: unknown, fallback: string): string {
  return error instanceof RequestRefused ? error.message : fallback
}

type Question = 'activate' | 'discard' | 'remove'

/** A question that is open, and the letter paper it was asked about. */
interface Asked {
  readonly what: Question
  readonly paper: LetterPaperView
}

/** On which pages a letter paper lies, inside a sentence. */
const onPages: Readonly<Record<LetterPaperPages, string>> = {
  all: 'auf jeder Seite',
  first: 'auf Seite 1',
}

/** What each button that decides something asks before it does, about a draft on these pages. */
const questionsOn = (
  pages: LetterPaperPages,
): Readonly<
  Record<Question, { title: string; confirm: string; text: string; tone: 'primary' | 'danger' }>
> => ({
  activate: {
    title: 'Briefpapier aktivieren?',
    confirm: 'Aktivieren',
    text:
      `Alle Belege, die ab jetzt festgeschrieben werden, tragen es ${onPages[pages]}, statt Name ` +
      'und Logo. Was schon festgeschrieben ist, bleibt, wie es ist.',
    tone: 'primary',
  },
  discard: {
    title: 'Entwurf verwerfen?',
    confirm: 'Verwerfen',
    text: 'Das Bild und die Einstellungen des Entwurfs gehen verloren. An neuen Belegen ändert sich nichts.',
    tone: 'danger',
  },
  remove: {
    title: 'Briefpapier entfernen?',
    confirm: 'Entfernen',
    text:
      'Neue Belege tragen oben dann wieder Name und Logo. Was schon festgeschrieben ist, behält ' +
      'sein Briefpapier.',
    tone: 'danger',
  },
})

/** The settings as they stand on the screen: the lengths as typed, which may be no number yet. */
interface Typed {
  readonly pages: LetterPaperPages
  readonly top: string
  readonly senderLine: boolean
  readonly raise: string
}

function typedFrom(layout: LetterPaperLayout): Typed {
  return {
    pages: layout.pages,
    top: String(layout.followingPagesTopMm),
    senderLine: layout.senderLine,
    raise: String(layout.footerRaiseMm),
  }
}

/** The settings a letter paper is kept with, or those one starts with while there is none. */
const settingsOf = (paper: LetterPaperView | null) =>
  typedFrom(paper?.layout ?? defaultLetterPaperLayout)

const millimetres = (typed: string) => (/^\d+$/.test(typed.trim()) ? Number(typed) : Number.NaN)

/** What is on the screen as a layout, with why a length is refused beside it. */
function read(typed: Typed) {
  const layout: LetterPaperLayout = {
    version: letterPaperLayoutVersion,
    pages: typed.pages,
    followingPagesTopMm: millimetres(typed.top),
    senderLine: typed.senderLine,
    footerRaiseMm: millimetres(typed.raise),
  }

  return {
    layout,
    topProblem: followingPagesTopProblem(layout.followingPagesTopMm),
    raiseProblem: footerRaiseProblem(layout.footerRaiseMm),
  }
}

/** Whether both are the same picture, laid out the same: what the server takes a change for. */
function isSame(one: LetterPaperView, other: LetterPaperView | null): boolean {
  return (
    other !== null && one.sha256 === other.sha256 && sameLetterPaperLayout(one.layout, other.layout)
  )
}

/**
 * The letter paper of the business (#1411): a picture of an A4 page behind
 * every page of a document or behind the first, and how the document is laid
 * out on it. What is uploaded or changed is a draft first, with a preview, and
 * in use only once the owner activates it, so that no invoice goes out on
 * something nobody looked at.
 *
 * The preview shows the settings as they stand on the screen, kept or not.
 * What would go on without them, activating the draft or another picture,
 * waits until they are kept.
 *
 * A change holds everything here until what stands after it is read
 * (opengewerk#1365), also for whoever left the page meanwhile and came back.
 *
 * Every button sends along the picture and the layout it was pressed for;
 * changed by somebody else in the meantime, the server refuses it.
 */
export function LetterPaperSection({
  paper: { active, draft },
  mayWrite,
}: {
  readonly paper: LetterheadView['paper']
  readonly mayWrite: boolean
}) {
  const queries = useQueryClient()
  const [trouble, setTrouble] = useState<string | null>(null)
  // Of its own: a preview that comes late says nothing about a change made since.
  const [unseen, setUnseen] = useState<string | null>(null)
  const [asking, setAsking] = useState<Asked | null>(null)

  // Asked about the one that stood there: of another, somebody has to ask anew.
  if (asking !== null && !isSame(asking.paper, asking.what === 'remove' ? active : draft)) {
    setAsking(null)
  }

  const picker = useRef<HTMLInputElement>(null)

  const shown = draft ?? active
  // What somebody changed and did not keep yet stays where somebody else sets
  // another letter paper meanwhile, and what nobody touched shows theirs.
  const [settings, setSettings, , , lost] = useFollowingDraft(settingsOf(shown))
  // The room is locked with the first page alone. Where somebody else set that over a
  // length half typed, it could not be put right there any more: the kept one stands.
  const stuck =
    settings.pages === 'first' && followingPagesTopProblem(millimetres(settings.top)) !== null
  const typed = shown && (stuck ? { ...settings, top: settingsOf(shown).top } : settings)
  const onScreen = typed && read(typed)
  const wrong =
    onScreen !== null && (onScreen.topProblem !== null || onScreen.raiseProblem !== null)
  const unkept =
    shown !== null && onScreen !== null && !sameLetterPaperLayout(onScreen.layout, shown.layout)

  // The settings are kept, and what stands now is still to be read.
  const [unread, setUnread] = useState(false)

  // Changed by somebody else: show what is there now, beside the reason.
  const readChanged = async (error: unknown) => {
    if (error instanceof RequestRefused && error.status === 409) {
      await readAnew(queries, letterheadKey)
    }
  }

  // After a change of this person the settings begin anew, also where somebody has
  // set back meanwhile what stood there before, which looks as if nothing had been read.
  const begin = () => {
    const paper = queries.getQueryData<LetterheadView>(letterheadKey)?.paper

    setSettings(settingsOf(paper?.draft ?? paper?.active ?? null))
  }

  const done = {
    onSuccess: async () => {
      setTrouble(null)
      setUnseen(null)
      // First, or it would stand before a page that could not be read anew.
      setAsking(null)
      // Read, and not taken from the answer: one that comes late would cover
      // what was changed after it.
      await readAnew(queries, letterheadKey)
    },
    onError: async (error: unknown) => {
      setAsking(null)
      setTrouble(saidWhy(error, 'Das Briefpapier ließ sich nicht ändern.'))
      await readChanged(error)
    },
  }

  const upload = useMutation({
    mutationKey: paperWrite,
    mutationFn: uploadPaper,
    ...done,
    onSuccess: async () => {
      await done.onSuccess()
      begin()
    },
  })
  const layout = useMutation({
    mutationKey: paperWrite,
    mutationFn: ({ paper, layout }: { paper: LetterPaperView; layout: LetterPaperLayout }) =>
      changePaperLayout(paper, layout),
    ...done,
    onSuccess: async () => {
      setUnread(true)
      await done.onSuccess()
      setUnread(false)
      begin()
    },
    onError: async (error) => {
      lost(error, settings)
      await done.onError(error)
    },
  })
  const decide = useMutation({
    mutationKey: paperWrite,
    mutationFn: ({ what, paper }: Asked) => decidePaper(what, paper),
    ...done,
    onSuccess: async (_, asked) => {
      await done.onSuccess()

      // Beside a draft the settings are those of the draft, also of one that came meanwhile.
      const drafted = queries.getQueryData<LetterheadView>(letterheadKey)?.paper.draft ?? null

      if (asked.what !== 'remove' || drafted === null) {
        begin()
      }
    },
  })
  const preview = useMutation({
    mutationFn: ({
      tab,
      paper,
      layout,
    }: {
      tab: Window | null
      paper: LetterPaperView
      layout: LetterPaperLayout
    }) => showInTab(tab, () => previewPaper(paper, layout), 'Vorschau Briefpapier.pdf'),
    onSuccess: () => {
      setUnseen(null)
    },
    onError: async (error) => {
      setUnseen(saidWhy(error, 'Die Vorschau kam nicht an.'))
      await readChanged(error)
    },
  })

  const busy = useIsMutating({ mutationKey: paperWrite }) > 0
  const question = asking === null ? null : questionsOn(asking.paper.layout.pages)[asking.what]

  return (
    <Panel title="Eigenes Briefpapier" roomy>
      <Confirm
        open={question !== null}
        title={question?.title ?? ''}
        confirm={question?.confirm ?? ''}
        tone={question?.tone ?? 'danger'}
        busy={busy}
        onConfirm={() => {
          if (asking !== null) {
            decide.mutate(asking)
          }
        }}
        onCancel={() => {
          setAsking(null)
        }}
      >
        {question?.text}
      </Confirm>

      <p className="mb-3 text-[13px] leading-[1.45] text-ink-muted">
        {active
          ? `Neue Belege tragen dieses Briefpapier ${onPages[active.layout.pages]}, statt Name und Logo.`
          : `Eine A4-Seite als Bild, die neue Belege ${onPages[draft?.layout.pages ?? 'all']} tragen, statt Name und Logo. Bis zum Aktivieren ändert sich nichts.`}{' '}
        Die Fußzeile mit den Pflichtangaben kommt weiter aus diesem Briefkopf.
      </p>

      <div className="flex flex-wrap items-start gap-[18px]">
        {active ? <Sheet which="active" paper={active} label="Aktiv" /> : null}
        {draft ? <Sheet which="draft" paper={draft} label="Entwurf, noch nicht aktiv" /> : null}
        {shown === null ? (
          <div className="flex h-[212px] w-[150px] shrink-0 items-center justify-center rounded-control border border-line bg-surface-sunken p-2">
            <p className="text-center text-[13px] leading-[1.4] text-ink-muted">
              Noch kein Briefpapier.
            </p>
          </div>
        ) : null}

        <div className="flex min-w-0 flex-1 basis-64 flex-col gap-3">
          {shown && typed && onScreen ? (
            <LayoutForm
              typed={typed}
              kept={typedFrom(shown.layout)}
              topProblem={onScreen.topProblem}
              raiseProblem={onScreen.raiseProblem}
              unkept={unkept}
              unread={unread}
              becomesDraft={draft === null}
              mayWrite={mayWrite}
              busy={busy}
              onType={setSettings}
              onKeep={() => {
                layout.mutate({ paper: shown, layout: onScreen.layout })
              }}
            />
          ) : null}

          {mayWrite && shown && onScreen ? (
            <div className="flex flex-wrap gap-2">
              <Button
                icon={Eye}
                disabled={preview.isPending || busy || wrong}
                onClick={() => {
                  preview.mutate({ tab: openWaitingTab(), paper: shown, layout: onScreen.layout })
                }}
              >
                {preview.isPending ? 'Vorschau entsteht' : 'Vorschau öffnen'}
              </Button>
              {draft ? (
                <>
                  <Button
                    tone="primary"
                    icon={Check}
                    disabled={busy || unkept}
                    onClick={() => {
                      setAsking({ what: 'activate', paper: draft })
                    }}
                  >
                    Aktivieren
                  </Button>
                  <Button
                    disabled={busy}
                    onClick={() => {
                      setAsking({ what: 'discard', paper: draft })
                    }}
                  >
                    Entwurf verwerfen
                  </Button>
                </>
              ) : null}
            </div>
          ) : null}

          {mayWrite ? (
            <div className="flex flex-wrap gap-2">
              <Button
                icon={Upload}
                disabled={busy || unkept}
                onClick={() => {
                  picker.current?.click()
                }}
              >
                {upload.isPending
                  ? 'Wird geprüft'
                  : shown
                    ? 'Anderes Bild wählen'
                    : 'Briefpapier wählen'}
              </Button>
              {active ? (
                <Button
                  disabled={busy}
                  onClick={() => {
                    setAsking({ what: 'remove', paper: active })
                  }}
                >
                  Briefpapier entfernen
                </Button>
              ) : null}
              <input
                ref={picker}
                type="file"
                tabIndex={-1}
                aria-hidden="true"
                aria-label="Bild des Briefpapiers"
                className="sr-only"
                accept={letterPaperMediaTypes.join(',')}
                disabled={busy || unkept}
                onChange={(event) => {
                  const file = event.target.files?.[0]

                  event.target.value = ''

                  if (!file) {
                    return
                  }

                  // Said here: a proxy in front of the server turns a larger
                  // file away without a sentence.
                  if (file.size > largestLetterPaperBytes) {
                    setTrouble(
                      `Das Bild ist größer als ${largestInMegabytes} MB. Mit 300 dpi, oder als JPEG statt als PNG, wird die Datei kleiner.`,
                    )
                    return
                  }

                  upload.mutate(file)
                }}
              />
            </div>
          ) : null}

          <p className="text-[13px] text-ink-muted">
            PNG oder JPEG in RGB oder Graustufen, A4 im Hochformat mit{' '}
            {`${String(smallestLetterPaper.width)} × ${String(smallestLetterPaper.height)} bis ${String(largestLetterPaper.width)} × ${String(largestLetterPaper.height)}`}{' '}
            Pixeln, höchstens {largestInMegabytes}&nbsp;MB.
          </p>
          <UncheckedFiles asks={mayWrite} />
        </div>
      </div>

      {[trouble, unseen].map((said, at) =>
        said === null ? null : (
          <p key={at} role="alert" className="mt-3 text-body font-semibold text-conflict">
            {said}
          </p>
        ),
      )}
    </Panel>
  )
}

/** A letter paper as the small sheet it is, on white in both grounds. */
function Sheet({
  which,
  paper,
  label,
}: {
  readonly which: 'active' | 'draft'
  readonly paper: LetterPaperView
  readonly label: string
}) {
  return (
    <figure className="m-0 w-[150px] shrink-0">
      <img
        src={paperAddress(which, paper)}
        alt={which === 'active' ? 'Das aktive Briefpapier' : 'Der Entwurf des Briefpapiers'}
        className="block h-[212px] w-[150px] rounded-control border border-line bg-paper object-contain"
      />
      <figcaption className="mt-1.5 text-[13px] font-semibold">{label}</figcaption>
    </figure>
  )
}

/**
 * How a document is laid out on the letter paper, all of it kept with one
 * button. The office sees the same settings and changes none.
 */
function LayoutForm({
  typed,
  kept,
  topProblem,
  raiseProblem,
  unkept,
  unread,
  becomesDraft,
  mayWrite,
  busy,
  onType,
  onKeep,
}: {
  readonly typed: Typed
  readonly kept: Typed
  readonly topProblem: string | null
  readonly raiseProblem: string | null
  /** Something on the screen is not what is kept. */
  readonly unkept: boolean
  /** It is kept by now, and only what stands has not been read yet. */
  readonly unread: boolean
  /** The paper is in use: a change makes a draft of it. */
  readonly becomesDraft: boolean
  readonly mayWrite: boolean
  readonly busy: boolean
  readonly onType: (typed: Typed) => void
  readonly onKeep: () => void
}) {
  const wrong = topProblem !== null || raiseProblem !== null
  const firstOnly = typed.pages === 'first'
  // A change begins the settings anew once it is read, and what was typed while it
  // was on its way would be gone without a word. The lengths are only read and
  // not disabled, so that the focus stays in the one whose Enter kept them.
  const fixed = !mayWrite || busy

  return (
    <form
      className="flex flex-col items-start gap-3"
      onSubmit={(event) => {
        event.preventDefault()

        if (unkept && !wrong && !busy) {
          onKeep()
        }
      }}
    >
      <div className="w-full max-w-80">
        <Choice
          label="Briefpapier auf"
          options={[
            { value: 'all', label: 'Alle Seiten' },
            { value: 'first', label: 'Nur Seite 1' },
          ]}
          value={typed.pages}
          disabled={fixed}
          onChange={(pages) => {
            // The room is locked with the first page alone, and what cannot be
            // kept could not be put right there any more.
            onType({ ...typed, pages, top: topProblem === null ? typed.top : kept.top })
          }}
        />
      </div>
      <Field
        label="Raum oben auf Folgeseiten"
        name="followingPagesTopMm"
        inputMode="numeric"
        autoComplete="off"
        numeric
        unit="mm"
        className="max-w-24 disabled:border-line disabled:text-disabled"
        readOnly={fixed}
        disabled={firstOnly}
        value={typed.top}
        problem={topProblem ?? undefined}
        hint={
          firstOnly
            ? 'Gilt nur mit Briefpapier auf allen Seiten. Ohne es beginnt der Text ab Seite 2 bei 15 mm.'
            : `Ab Seite 2 beginnt der Text so weit unter dem Blattrand, ${String(followingPagesTopRange.from)} bis ${String(followingPagesTopRange.to)} mm.`
        }
        onChange={(event) => {
          onType({ ...typed, top: event.target.value })
        }}
      />
      <div className="flex w-full max-w-80 flex-col gap-1">
        <Choice
          label="Absenderzeile über der Anschrift"
          options={[
            { value: 'print', label: 'Drucken' },
            { value: 'omit', label: 'Weglassen' },
          ]}
          value={typed.senderLine ? 'print' : 'omit'}
          disabled={fixed}
          onChange={(choice) => {
            onType({ ...typed, senderLine: choice === 'print' })
          }}
        />
        <p className="text-[13px] leading-[1.4] text-ink-faint">
          Weglassen, wenn sie schon auf dem Briefpapier steht.
        </p>
      </div>
      <Field
        label="Fußzeile höher setzen"
        name="footerRaiseMm"
        inputMode="numeric"
        autoComplete="off"
        numeric
        unit="mm"
        className="max-w-24"
        readOnly={fixed}
        value={typed.raise}
        problem={raiseProblem ?? undefined}
        hint={`${String(footerRaiseRange.from)} mm lässt sie, wo sie ist. Höher setzen, wenn unten ein Balken auf dem Briefpapier steht. Höchstens ${String(footerRaiseRange.to)} mm.`}
        onChange={(event) => {
          onType({ ...typed, raise: event.target.value })
        }}
      />
      {mayWrite ? (
        <>
          {/* There from the start, so that a reader says it when it fills. */}
          <p role="status" className="text-[13px] leading-[1.45] text-ink">
            {unread
              ? 'Die Einstellungen sind übernommen. Der neue Stand wird noch geladen.'
              : unkept
                ? (becomesDraft
                    ? 'Erst übernehmen: Daraus wird ein Entwurf. Ein anderes Bild wählen geht, sobald die Einstellungen übernommen sind.'
                    : 'Erst übernehmen: Aktivieren und ein anderes Bild wählen geht, sobald die Einstellungen übernommen sind.') +
                  (wrong ? '' : ' Die Vorschau zeigt sie schon jetzt.')
                : becomesDraft
                  ? 'Eine Änderung wird zuerst ein Entwurf.'
                  : ''}
          </p>
          {unkept ? (
            <Button type="submit" disabled={busy || wrong}>
              Einstellungen übernehmen
            </Button>
          ) : null}
        </>
      ) : null}
    </form>
  )
}
