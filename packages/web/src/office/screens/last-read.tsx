import { FromBefore, NoteBox } from '@opengewerk/platform-web/office'
import { useSyncStatus } from '@opengewerk/platform-web/sync'
import type { UseQueryResult } from '@tanstack/react-query'

/**
 * Said above what stays on the page where the server is out of reach: that
 * there is no connection, or that only this reading failed. What is typed
 * below stays either way.
 */
export function LastRead({
  asked,
  offline,
}: {
  /** What the page was read with; nothing for one that is new. */
  readonly asked?: UseQueryResult | undefined
  /** Why it takes a connection. */
  readonly offline: string
}) {
  const { online } = useSyncStatus()

  if (!online) {
    return (
      <div role="status">
        <NoteBox tone="waiting">
          {offline}
          {asked ? ' Hier steht, was zuletzt geladen wurde.' : null}
        </NoteBox>
      </div>
    )
  }

  return asked ? <FromBefore asked={asked} /> : null
}
