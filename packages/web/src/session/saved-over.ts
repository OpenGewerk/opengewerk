/**
 * A record as it stands, with the answer to its save in it. Not where it was read
 * after that save and somebody else has changed it by then: the answer that comes
 * later is the older of the two. The server names the moment of a change in
 * `updatedAt`; an answer without one counts as the newer.
 */
export function savedOver<Stands extends object>(
  stands: Stands | undefined,
  saved: Partial<Stands>,
): Stands | undefined {
  const changed = (record: object) => ('updatedAt' in record ? String(record.updatedAt) : '')

  if (stands === undefined || (changed(saved) !== '' && changed(stands) > changed(saved))) {
    return stands
  }

  return { ...stands, ...saved }
}
