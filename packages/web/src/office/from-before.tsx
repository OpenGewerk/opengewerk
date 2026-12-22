import { Button } from '@opengewerk/platform-web'
import { NoteBox } from '@opengewerk/platform-web/office'
import { isRefusedForGood } from '@opengewerk/platform-web/sync'
import type { UseQueryResult } from '@tanstack/react-query'
import { TriangleAlert } from 'lucide-react'
import { useLayoutEffect, useRef } from 'react'

/**
 * Whether a screen has nothing to show of what it asked for: it never came, or
 * the server says no to it now. One that only failed this time leaves what was
 * read before, and with it whatever somebody is typing.
 */
export function missing(asked: Pick<UseQueryResult, 'data' | 'isError' | 'error'>): boolean {
  return asked.isError && (asked.data === undefined || isRefusedForGood(asked.error))
}

/**
 * Said above what was read before, where reading it anew failed, with a way to
 * ask again. `locked` where nothing can be changed until that worked.
 *
 * A field that is locked while somebody is in it loses the focus, and whoever
 * goes by the keyboard would start at the top of the page: the focus waits
 * here, and goes back into the field once it is open again.
 */
export function FromBefore({
  asked,
  locked = false,
}: {
  readonly asked: Pick<UseQueryResult, 'isError' | 'isFetching' | 'refetch'>
  readonly locked?: boolean
}) {
  const notice = useRef<HTMLDivElement>(null)
  const left = useRef<HTMLElement | null>(null)

  useLayoutEffect(() => {
    const current = document.activeElement

    if (!asked.isError) {
      // Only where nobody went anywhere else: with the notice its focus is gone.
      if (current === null || current === document.body) {
        left.current?.focus()
      }

      left.current = null
    } else if (current instanceof HTMLElement && current.closest('fieldset[disabled]') !== null) {
      left.current = current
      notice.current?.focus()
    }
  }, [asked.isError])

  return asked.isError ? (
    // It stays in sight: a form far down that waits for it says nothing itself.
    <div
      ref={notice}
      role="status"
      tabIndex={-1}
      className="sticky top-[calc(var(--sticky-top)+8px)] z-10"
    >
      <NoteBox
        tone="waiting"
        icon={TriangleAlert}
        action={
          <Button
            size="small"
            disabled={asked.isFetching}
            onClick={() => {
              void asked.refetch()
            }}
          >
            Noch einmal laden
          </Button>
        }
      >
        Der neue Stand ließ sich nicht laden. Hier steht, was zuletzt geladen wurde.
        {locked ? ' Ändern lässt es sich erst wieder, wenn er da ist.' : null}
      </NoteBox>
    </div>
  ) : null
}
