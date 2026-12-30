import { UnprocessableEntityException } from '@nestjs/common'

import { UnreadableInvoice } from '../purchase/invoice-xml.js'
import {
  type Beside,
  type ReadFile,
  type ReadingBudget,
  readReceived,
} from '../purchase/read-received.js'
import type { ScanToo } from './incoming-file.js'

/** Reads the invoice in a file for somebody who asked, or tells them why there is none. */
export const readOrRefuse = (bytes: Uint8Array, beside: Beside = null): Promise<ReadFile> =>
  readReceived(bytes, beside).catch(refused)

/** The same for one somebody takes in. */
export const acceptOrRefuse = (bytes: Uint8Array, scanToo: ScanToo): Promise<ReadFile> =>
  acceptInvoice(bytes, scanToo).catch(refused)

function refused(error: unknown): never {
  if (error instanceof UnreadableInvoice) {
    throw new UnprocessableEntityException(error.message)
  }

  throw error
}

/**
 * Reads an invoice that is being taken in, and sends the papers inside it
 * through the virus scanner: it saw them as text only, and somebody will open
 * them as files.
 */
export async function acceptInvoice(
  bytes: Uint8Array,
  scanToo: ScanToo,
  budget?: ReadingBudget,
): Promise<ReadFile> {
  const read = await readReceived(bytes, 'all', budget)

  for (const paper of read.papers) {
    await scanToo(paper)
  }

  return read
}
