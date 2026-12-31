import { ServiceUnavailableException, UnprocessableEntityException } from '@nestjs/common'

import { ReaderUnavailable } from '../apart.js'
import { UnreadableInvoice } from '../purchase/invoice-xml.js'
import {
  type InvoiceToKeep,
  type ReadFile,
  type ReadingBudget,
  readReceived,
  readToKeep,
} from '../purchase/read-received.js'
import type { ScanToo } from './incoming-file.js'

/** Reads the invoice in a file for somebody who asked, or tells them why there is none. */
export const readOrRefuse = (
  bytes: Uint8Array,
  tenantId: string,
  place: number | null = null,
): Promise<ReadFile> => readReceived(bytes, tenantId, place).catch(refused)

/** The same for one somebody takes in. */
export const acceptOrRefuse = (
  bytes: Uint8Array,
  tenantId: string,
  scanToo: ScanToo,
): Promise<InvoiceToKeep> => acceptInvoice(bytes, tenantId, scanToo).catch(refused)

function refused(error: unknown): never {
  if (error instanceof UnreadableInvoice) {
    throw new UnprocessableEntityException(error.message)
  }

  if (error instanceof ReaderUnavailable) {
    throw new ServiceUnavailableException(
      'Der Speicher der Instanz reicht gerade nicht, um die Datei zu lesen. Bitte gleich noch einmal versuchen.',
    )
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
  tenantId: string,
  scanToo: ScanToo,
  budget?: ReadingBudget,
): Promise<InvoiceToKeep> {
  const { keep, papers } = await readToKeep(bytes, tenantId, budget)

  for (const paper of papers) {
    await scanToo(paper)
  }

  return keep
}
