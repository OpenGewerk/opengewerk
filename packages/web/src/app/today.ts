import type { IsoDate } from '@opengewerk/domain'
import { today } from '@opengewerk/platform-web/format'
import { useSyncExternalStore } from 'react'

function everyHalfMinute(changed: () => void): () => void {
  const timer = setInterval(changed, 30_000)

  return () => {
    clearInterval(timer)
  }
}

const day = (): IsoDate => today() as IsoDate

/** The day in Berlin, also on a page that stays open over midnight: it is shown anew then. */
export function useToday(): IsoDate {
  return useSyncExternalStore(everyHalfMinute, day, day)
}
