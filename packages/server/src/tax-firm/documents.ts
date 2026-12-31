import { createHash } from 'node:crypto'

import { HttpException, Injectable } from '@nestjs/common'
import { type DocumentId, invoiceKinds } from '@opengewerk/domain'
import { type Actor, Database, isUuid, type TenantTransaction } from '@opengewerk/platform-server'
import { eq, sql } from 'drizzle-orm'

import { DocumentFiles } from '../api/document-files.js'
import { documentFiles, files } from '../database/schema/index.js'
import { notRestricted } from '../privacy/customer-erasure.js'
import type { AskingFirm } from './connections.js'
import { ContractFile, ContractRefusal } from './door.js'
import { pairIdsOf } from './reading.js'

/**
 * The documents of the books for a connected tax firm (#352): an invoice of
 * the business as it was issued, or one a supplier wrote, each with its
 * files. Where a file is fetched stands in the answer; it takes the same
 * token and the same scope.
 */

interface Paper {
  readonly role: 'image' | 'pdf' | 'einvoice_xml' | 'attachment'
  readonly mediaType: string
  readonly sha256: string
  readonly sizeBytes: number
}

/** The files an issued document can keep, with what each of them is. */
const issuedPapers = {
  pdf: { role: 'pdf', mediaType: 'application/pdf' },
  zugferd: { role: 'pdf', mediaType: 'application/pdf' },
  xrechnung: { role: 'einvoice_xml', mediaType: 'application/xml' },
} as const
type Purpose = keyof typeof issuedPapers

interface Found {
  readonly id: string
  readonly outgoing: boolean
  readonly number: string
  readonly kind: string
  readonly documentDate: string
  readonly partner: string
  readonly net: string
  readonly gross: string
  readonly entries: readonly string[]
  readonly sha256: string | null
  readonly mediaType: string | null
  readonly sizeBytes: string | null
}

/** The papers of the business that belong to its books: its invoices, and the reminders, which may claim a fee. */
const bookedKinds = [...invoiceKinds, 'dunning_notice', 'dunning_cancellation'] as const

/** The kinds that are no invoice, in the words of the contract. */
const typeOfKind: Readonly<Record<string, string>> = {
  credit_note: 'credit_note',
  cancellation_invoice: 'credit_note',
  dunning_notice: 'other',
  dunning_cancellation: 'other',
}

const gone = () => new ContractRefusal(404, 'not_found', 'Diesen Beleg gibt es nicht.')

/** What the connection does in the books of the business, under the name of nobody here. */
const actorOf = (firm: AskingFirm): Actor => ({ tenantId: firm.tenantId, reason: 'tax-firm' })

@Injectable()
export class FirmDocuments {
  constructor(
    private readonly database: Database,
    private readonly files: DocumentFiles,
  ) {}

  async document(firm: AskingFirm, id: string, under: string) {
    const found = await this.found(firm, id)
    const papers = await this.papersOf(firm, found)
    const entries = await this.database.readingTenant(actorOf(firm), (tx) =>
      pairIdsOf(tx, found.entries),
    )

    return {
      id: found.id,
      document_number: found.number,
      document_type: found.outgoing ? (typeOfKind[found.kind] ?? 'outgoing_invoice') : found.kind,
      document_date: found.documentDate,
      partner_name: found.partner,
      total_gross_cents: Number(found.gross),
      total_net_cents: Number(found.net),
      currency: 'EUR',
      // Issued, or approved and booked: from then on it stays as it is.
      is_locked: true,
      journal_entry_ids: entries,
      files: papers.map((paper) => ({
        role: paper.role,
        content_type: paper.mediaType,
        sha256: paper.sha256,
        size_bytes: paper.sizeBytes,
        download_url: `${under}/documents/${found.id}/files/${paper.sha256}`,
        // Of one a supplier sent only the file is known here, and that names its format itself.
        ...(found.outgoing && paper.role === 'einvoice_xml'
          ? { einvoice_format: 'xrechnung' }
          : {}),
      })),
    }
  }

  /**
   * One file of a document, by its hash, and only of one that document has.
   * Read alone: another one of it that is damaged keeps nobody from this one.
   */
  async file(firm: AskingFirm, id: string, sha256: string): Promise<ContractFile> {
    const found = await this.found(firm, id)
    // The address of a file is given out once it is kept, so none is made here.
    const papers = found.outgoing
      ? [...(await this.kept(firm, id)).values()]
      : await this.papersOf(firm, found)
    // The store knows no business: this is what keeps the files of the others apart.
    const paper = papers.find((each) => each.sha256 === sha256)

    if (paper === undefined) {
      throw new ContractRefusal(404, 'not_found', 'Diese Datei gibt es an dem Beleg nicht.')
    }

    return new ContractFile(await this.files.read(sha256), paper.mediaType, sha256)
  }

  /** The files an issued document keeps by now, read off their rows and not off the store. */
  private kept(firm: AskingFirm, id: string): Promise<ReadonlyMap<Purpose, Paper>> {
    return this.database.readingTenant(actorOf(firm), async (tx) => {
      const rows = await tx
        .select({
          purpose: documentFiles.purpose,
          sha256: files.sha256,
          sizeBytes: files.sizeBytes,
        })
        .from(documentFiles)
        .innerJoin(files, eq(files.id, documentFiles.fileId))
        .where(eq(documentFiles.documentId, id as DocumentId))

      return new Map(
        rows.flatMap(({ purpose, ...file }) =>
          purpose in issuedPapers
            ? [[purpose as Purpose, { ...issuedPapers[purpose as Purpose], ...file }] as const]
            : [],
        ),
      )
    })
  }

  private async found(firm: AskingFirm, id: string): Promise<Found> {
    const found = isUuid(id)
      ? await this.database.readingTenant(
          actorOf(firm),
          async (tx) => (await outgoing(tx, id)) ?? (await incoming(tx, id)),
        )
      : null

    if (found === null) {
      throw gone()
    }

    return found
  }

  private async papersOf(firm: AskingFirm, found: Found): Promise<readonly Paper[]> {
    if (!found.outgoing) {
      const { sha256, mediaType } = found

      return sha256 === null || mediaType === null
        ? []
        : [
            {
              role: mediaType.startsWith('image/')
                ? 'image'
                : mediaType === 'application/pdf'
                  ? 'pdf'
                  : /xml$/.test(mediaType)
                    ? 'einvoice_xml'
                    : 'attachment',
              mediaType,
              sha256,
              sizeBytes: Number(found.sizeBytes),
            },
          ]
    }

    const papers: Paper[] = []
    const kept = await this.kept(firm, found.id)

    // The ZUGFeRD PDF is the same page with the invoice in it: where there is one, the firm gets that.
    for (const purpose of [kept.has('zugferd') ? 'zugferd' : 'pdf', 'xrechnung'] as const) {
      const before = kept.get(purpose)

      if (before !== undefined) {
        papers.push(before)
        continue
      }

      try {
        const { bytes } = await this.files.issued(actorOf(firm), found.id, purpose)

        papers.push({
          ...issuedPapers[purpose],
          sha256: createHash('sha256').update(bytes).digest('hex'),
          sizeBytes: bytes.byteLength,
        })
      } catch (error) {
        // Not every invoice can be an e-invoice, and then it has no XML.
        if (
          purpose !== 'xrechnung' ||
          !(error instanceof HttpException) ||
          ![409, 422].includes(error.getStatus())
        ) {
          throw error
        }
      }
    }

    return papers
  }
}

async function outgoing(tx: TenantTransaction, id: string): Promise<Found | null> {
  const { rows } = await tx.execute<Record<string, unknown>>(sql`
    select d.id, true as outgoing, d.number, d.kind,
           to_char(d.document_date, 'YYYY-MM-DD') as "documentDate",
           coalesce(s.content -> 'recipient' ->> 'name', '') as partner,
           coalesce((s.content -> 'totals' ->> 'netCents')::bigint,
                    (s.content -> 'billed' ->> 'netCents')::bigint, 0) as net,
           coalesce((s.content -> 'totals' ->> 'grossCents')::bigint,
                    (s.content -> 'billed' ->> 'grossCents')::bigint, 0) as gross,
           array(select e.id::text from journal_entries e
                  where e.tenant_id = d.tenant_id and e.document_id = d.id order by e.year, e.number) as entries,
           null as sha256, null as "mediaType", null as "sizeBytes"
      from documents d
      join document_snapshots s on s.tenant_id = d.tenant_id and s.document_id = d.id
     where d.id = ${id}::uuid and d.deleted_at is null and d.number is not null
       and d.kind in (${sql.join(
         bookedKinds.map((kind) => sql`${kind}`),
         sql`, `,
       )})
       and ${notRestricted(sql`d.customer_id`)}`)

  return (rows[0] as unknown as Found | undefined) ?? null
}

async function incoming(tx: TenantTransaction, id: string): Promise<Found | null> {
  const { rows } = await tx.execute<Record<string, unknown>>(sql`
    select i.id, false as outgoing, i.number,
           case when i.credit_note then 'credit_note' else 'incoming_invoice' end as kind,
           to_char(i.issued_on, 'YYYY-MM-DD') as "documentDate", s.name as partner,
           i.net_cents as net, i.gross_cents as gross,
           array(select e.id::text from journal_entries e
                  where e.tenant_id = i.tenant_id
                    and coalesce(e.reverses_id, e.id) in (i.journal_entry_id, i.own_tax_entry_id, i.service_tax_entry_id)
                  order by e.year, e.number) as entries,
           f.sha256, f.media_type as "mediaType", f.size_bytes as "sizeBytes"
      from incoming_invoices i
      join suppliers s on s.tenant_id = i.tenant_id and s.id = i.supplier_id
      left join received_invoices r on r.tenant_id = i.tenant_id and r.id = i.received_invoice_id
      left join files f on f.tenant_id = i.tenant_id and f.sha256 = coalesce(r.file_sha256, i.file_sha256)
     where i.id = ${id}::uuid and i.state in ('approved', 'cancelled')`)

  return (rows[0] as unknown as Found | undefined) ?? null
}
