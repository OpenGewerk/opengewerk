const changed = (record: object) => ('updatedAt' in record ? String(record.updatedAt) : '')

/**
 * Whether a record was read after the save that `saved` answers, and somebody else
 * has changed it by then: an answer that comes later is the older of the two. The
 * server names the moment of a change in `updatedAt`; an answer without one counts
 * as the newer.
 */
export function changedSinceSaved(stands: object, saved: object): boolean {
  return changed(saved) !== '' && changed(stands) > changed(saved)
}

/** A record as it stands, with the answer to its save in it, unless it was changed since. */
export function savedOver<Stands extends object>(
  stands: Stands | undefined,
  saved: Partial<Stands>,
): Stands | undefined {
  return stands === undefined || changedSinceSaved(stands, saved) ? stands : { ...stands, ...saved }
}
