import { readAnew, useSaidOf } from '@opengewerk/platform-web/session'
import { RequestRefused } from '@opengewerk/platform-web/sync'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'

import {
  latestPeriod,
  type ParameterPeriod,
  readWhereChanged,
  setParameter,
  standsAsSent,
} from '../../session/parameters.js'

/**
 * Saves one setting that holds from a day on, a switch or a statement, and says how
 * that went: `saved` only as long as what was saved here is what stands, and `trouble`
 * with the reason, or `failed` where the server gave none. `periods` are those of the
 * setting. `onSaved` empties what was typed for it.
 */
export function useSettingSave(
  periods: readonly ParameterPeriod[],
  failed: string,
  onSaved?: () => void,
) {
  const queries = useQueryClient()
  const [trouble, setTrouble] = useState<string | null>(null)
  const [saved, say, settled] = useSaidOf<true>(JSON.stringify(latestPeriod(periods)))

  const save = useMutation({
    mutationFn: setParameter,
    // Of the attempt before, which the new one may not have.
    onMutate: () => {
      setTrouble(null)
    },
    onSuccess: async (_answer, sent) => {
      setTrouble(null)
      onSaved?.()
      say(true, 'change')

      await readAnew(queries, ['parameters'])
      settled(standsAsSent(queries, [sent]))
    },
    onError: async (error, sent) => {
      say(null)
      setTrouble(error instanceof RequestRefused ? error.message : failed)

      if (await readWhereChanged(queries, error, sent)) {
        setTrouble(null)
        onSaved?.()
        say(true)
      }
    },
  })

  return {
    save,
    saved: saved !== null,
    trouble,
    /** Something else is typed or pressed: what was said is not of that. */
    unsay: () => {
      say(null)
    },
  }
}
