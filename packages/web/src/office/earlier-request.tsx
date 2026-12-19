import { Button } from '@opengewerk/platform-web'
import { Check } from 'lucide-react'

/**
 * Stands in a form for money in place of its fields while a request sent
 * before for the same thing has no answer (#1318): what it was, the way to
 * send exactly that again, and the way to another booking. Whoever is here
 * decides which of the two it is; the form cannot know.
 */
export function EarlierRequest({
  summary,
  problem,
  busy,
  onAgain,
  onNew,
  onClose,
}: {
  /** "Rückzahlung von 25,00 € am 09.10.2026" */
  readonly summary: string
  readonly problem: string | null
  readonly busy: boolean
  readonly onAgain: () => void
  readonly onNew: () => void
  /** None where the form stands in a card and not in a dialog. */
  readonly onClose?: () => void
}) {
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <p className="m-0 text-[14px]" role="status">
        {`Auf eine Anfrage von vorhin kam noch keine Antwort: ${summary}.`}
      </p>
      <p className="m-0 text-[13px] leading-normal text-ink-muted">
        Ob sie gebucht ist, zeigt die Liste. „Noch einmal senden“ schickt genau dieselbe noch
        einmal, doppelt gebucht wird dabei nichts. Eine weitere Buchung beginnt mit „Neue Buchung“.
      </p>
      {problem === null ? null : (
        <p role="alert" className="m-0 text-body font-semibold text-conflict">
          {problem}
        </p>
      )}
      <div className="flex flex-wrap justify-end gap-2">
        {onClose === undefined ? null : (
          <Button onClick={onClose} disabled={busy}>
            Abbrechen
          </Button>
        )}
        <Button onClick={onNew} disabled={busy}>
          Neue Buchung
        </Button>
        <Button tone="primary" icon={Check} onClick={onAgain} disabled={busy}>
          Noch einmal senden
        </Button>
      </div>
    </div>
  )
}
