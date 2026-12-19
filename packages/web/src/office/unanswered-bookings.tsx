import { Button, Panel } from '@opengewerk/platform-web'
import { useState } from 'react'

import { sendAgain, setAside, useUnanswered } from '../app/money-request.js'

/**
 * The bookings nobody knows the fate of (#1318), as the board "Offene Posten,
 * Buchungen ohne Antwort" draws them: each can be sent again as it was, also
 * when the line it was made at is gone. Nothing shows while there are none.
 */
export function UnansweredBookings() {
  const unanswered = useUnanswered()
  const [problems, setProblems] = useState<Readonly<Record<string, string | null>>>({})

  if (unanswered.length === 0) {
    return null
  }

  return (
    <Panel title="Buchungen ohne Antwort">
      <p className="m-0 text-[13px] leading-normal text-ink-muted">
        Ob sie angekommen sind, ist offen. „Noch einmal senden“ schickt genau dieselbe; doppelt
        gebucht wird dabei nichts. Bis das geklärt ist, bitte dieselbe Buchung nicht neu erfassen.
        „Erledigt“ nimmt sie aus dieser Liste, etwa wenn sie schon unter den Posten steht.
      </p>
      <ul className="mt-2 text-[14px]" aria-label="Buchungen ohne Antwort">
        {unanswered.map(({ what, summary, running }) => {
          const problem = problems[what] ?? null

          return (
            <li
              key={what}
              className="flex flex-wrap items-center gap-2 border-b border-row py-2 first:border-t last:border-b-0"
            >
              <span className="min-w-0 grow [overflow-wrap:anywhere]">
                {summary}
                {problem === null || running ? null : (
                  <span role="alert" className="block text-[13px] font-semibold text-conflict">
                    {problem}
                  </span>
                )}
              </span>
              <Button
                size="small"
                disabled={running}
                aria-label={`${summary} erledigt`}
                onClick={() => {
                  setAside(what)
                }}
              >
                Erledigt
              </Button>
              <Button
                size="small"
                disabled={running}
                aria-label={`${summary} noch einmal senden`}
                onClick={() => {
                  void sendAgain(what).then((said) => {
                    setProblems((before) => ({ ...before, [what]: said }))
                  })
                }}
              >
                {running ? 'Wird gesendet' : 'Noch einmal senden'}
              </Button>
            </li>
          )
        })}
      </ul>
    </Panel>
  )
}
