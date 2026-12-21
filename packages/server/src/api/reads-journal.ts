import { ForbiddenException } from '@nestjs/common'
import { isAllowed, missingPermission } from '@opengewerk/domain'

import type { RequestIdentity } from './identity.js'

/**
 * A change in the journal answers with what it changed: the month, or the VAT
 * return it closed. Whoever books therefore reads as well: a role that may
 * book but not read would read through the answer.
 */
export function readsToo(identity: RequestIdentity): void {
  if (!isAllowed(identity, 'journal.read')) {
    throw new ForbiddenException(missingPermission('journal.read'))
  }
}
