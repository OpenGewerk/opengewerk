/**
 * A way into a place (opengewerk#286): the key safe in the yard, the code of
 * the alarm, the remote for the garage door. What it opens and a hint in words
 * travel like any record and stand in the audit log; the value itself does
 * not. It is sealed in the store of the secrets, bound to the tenant, the
 * purpose and the row, and a change of it shows at the row only as
 * `valueSetAt`. An application hangs its accesses on its own places and
 * decides who sees and sets a value; the rules of a value are the same.
 */

/** What a device or a screen knows of the value of an access, beside the row itself. */
export type AccessValueState = 'none' | 'readable' | 'unreadable'

/** What showing a value answers: the value where it opens, and else why there is none. */
export type RevealedAccess =
  | { readonly state: 'readable'; readonly value: string }
  | { readonly state: 'unreadable' }
  | { readonly state: 'none' }

export const accessDesignationMaxLength = 60
export const accessHintMaxLength = 300
export const accessValueMaxLength = 120

/** Why an access cannot be kept like this, as a sentence, or null when it can. */
export function accessProblem(access: {
  readonly designation: string
  readonly hint?: string | null
  readonly value?: string | null
}): string | null {
  const designation = access.designation.trim()

  if (designation === '') {
    return 'Ein Zugang braucht eine Bezeichnung, etwa „Schlüsseltresor Hof“.'
  }

  if ([...designation].length > accessDesignationMaxLength) {
    return `Die Bezeichnung eines Zugangs hat höchstens ${String(accessDesignationMaxLength)} Zeichen.`
  }

  if (access.hint && [...access.hint.trim()].length > accessHintMaxLength) {
    return `Der Hinweis zu einem Zugang hat höchstens ${String(accessHintMaxLength)} Zeichen.`
  }

  if (access.value && [...access.value].length > accessValueMaxLength) {
    return `Der Wert eines Zugangs hat höchstens ${String(accessValueMaxLength)} Zeichen.`
  }

  return null
}
