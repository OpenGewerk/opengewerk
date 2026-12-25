import type { SyncConflict } from '@opengewerk/domain'

/**
 * Why the signature under a protocol counts for nothing, whichever version
 * somebody chooses, or null for a conflict that leaves a choice. Sent again
 * it would be refused again, over the same facts of the appliance (#1367) or
 * the same photo (#1398).
 *
 * It says nothing of how the protocol stands: by the time somebody reads it,
 * a new signature may be there already.
 */
export function voidSignature(conflict: Pick<SyncConflict, 'fields' | 'reason'>): string | null {
  if (conflict.fields.includes('applianceFacts')) {
    return (
      'Diese Unterschrift gilt nicht, weil sich die Angaben des Geräts geändert haben, aus denen die ' +
      'Grenzwerte entstehen. Es braucht eine neue, nachdem jemand die Messwerte mit den neuen ' +
      'Grenzwerten angesehen hat.'
    )
  }

  // Of the answers of a protocol only a photo is a record of its own.
  if (conflict.reason === 'record_missing' && conflict.fields.includes('values')) {
    return (
      'Diese Unterschrift gilt nicht, weil ein Foto aus dem Protokoll gelöscht oder woanders abgelegt ' +
      'wurde. Es braucht eine neue, nachdem jemand das Foto im Protokoll ersetzt oder ' +
      'herausgenommen hat.'
    )
  }

  return null
}
