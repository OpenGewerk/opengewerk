import { Button } from '@opengewerk/platform-web'
import { NoteBox } from '@opengewerk/platform-web/office'
import { isRefusedForGood } from '@opengewerk/platform-web/sync'
import type { UseQueryResult } from '@tanstack/react-query'
import { TriangleAlert } from 'lucide-react'
import type { ReactNode } from 'react'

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
 */
export function FromBefore({
  asked,
  locked = false,
}: {
  readonly asked: Pick<UseQueryResult, 'isError' | 'isFetching' | 'refetch'>
  readonly locked?: boolean
}) {
  return asked.isError ? (
    // It stays in sight: a form far down that waits for it says nothing itself.
    <div role="status" className="sticky top-[calc(var(--sticky-top)+8px)] z-10">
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

/**
 * Holds the forms of settings over what was read before, where reading it anew
 * failed: somebody else may have changed them, and what goes out of the old
 * state would undo that. What is typed stays.
 */
export function UntilRead({
  asked,
  children,
}: {
  readonly asked: Pick<UseQueryResult, 'isError'>
  readonly children: ReactNode
}) {
  return (
    <fieldset disabled={asked.isError} className="m-0 flex min-w-0 flex-col gap-3 border-0 p-0">
      {children}
    </fieldset>
  )
}
