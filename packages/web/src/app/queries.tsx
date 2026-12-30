import type { Permission } from '@opengewerk/domain'
import { useRight, useRights } from '@opengewerk/platform-web/session'

/**
 * What the person in front of this screen may do in the business they are
 * working in, asked with a right of this application.
 *
 * The question itself is the foundation's (ADR 0010) and is answered from
 * what the server resolved for the session. What is added here is the list of
 * names it may be asked with: a right this application does not have is a
 * type error at the screen that asks for it, instead of an entry that never
 * shows.
 */
export function useMay(permission: Permission): boolean {
  return useRight(permission)
}

/**
 * Whether somebody reads the books of the business and nothing else of it, as
 * the tax adviser does (#326). Only once the rights are there: until then a
 * screen is what it is for everybody.
 */
export function useBooksOnly(): boolean {
  const rights = useRights()

  return rights.includes('journal.read') && !rights.includes('document.read')
}

/** Whether somebody sees an open tax audit and nothing else, as the auditor does (#345). */
export function useAuditOnly(): boolean {
  const rights = useRights()

  return rights.length > 0 && rights.every((right) => right === 'tax_audit.read')
}
