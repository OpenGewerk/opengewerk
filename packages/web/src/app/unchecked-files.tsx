import { SiteText } from '@opengewerk/platform-web/site'
import { useQuery } from '@tanstack/react-query'

import { scannerKey, scannerState } from '../session/scanner.js'
import { useMay } from './queries.js'

/** The sentence every place that takes files says when nothing checks them (#340). */
export const uncheckedFiles =
  'Dateien werden nicht auf Viren geprüft: Auf dieser Instanz läuft kein Virenscanner.'

/**
 * Said where files come in, and only when the instance answers that no virus
 * scanner runs (#340, #1284). It is asked of whoever may add the files there
 * (`asks`) and store a file, the right the question is behind; every role
 * that adds a logo or an import has it. No answer, offline on the site or
 * refused, says nothing: a scanner that is switched on and starting refuses
 * files instead, and says so with each.
 *
 * On the site at the size of the boards, in the office at the size of a hint.
 */
export function UncheckedFiles({
  asks,
  site = false,
}: {
  readonly asks: boolean
  readonly site?: boolean
}) {
  const stores = useMay('attachment.write')
  const enabled = asks && stores
  const scanner = useQuery({ queryKey: scannerKey, queryFn: scannerState, enabled })

  if (!enabled || scanner.data?.available !== false) {
    return null
  }

  return site ? (
    <SiteText muted size={15}>
      {uncheckedFiles}
    </SiteText>
  ) : (
    <p className="text-[13px] leading-[1.4] text-ink-muted">{uncheckedFiles}</p>
  )
}
