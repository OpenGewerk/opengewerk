import {
  BadGatewayException,
  Controller,
  ForbiddenException,
  Get,
  Inject,
  NotFoundException,
  Param,
  Res,
  ServiceUnavailableException,
  StreamableFile,
} from '@nestjs/common'
import {
  acceptanceOf,
  applianceSubject,
  type FormRecordStatus,
  isAllowed,
  type IsoDate,
  missingPermission,
  readApplianceFacts,
  readFormValues,
  shippedRules,
  warrantyTerms,
  yearsText,
} from '@opengewerk/domain'
import {
  addressLines,
  Database,
  isUuid,
  present,
  RENDERER,
  type Renderer,
  RendererUnavailableError,
} from '@opengewerk/platform-server'
import { and, eq, isNull } from 'drizzle-orm'
import type { Response } from 'express'

import {
  appliances,
  formRecords,
  installations,
  jobs,
  letterheads,
  sites,
  tenants,
} from '../database/schema/index.js'
import { type PrintedProtocol, protocolPrintJob } from '../forms/protocol-print.js'
import { tradeForms, tradeRules } from '../forms/registry.js'
import { RequiresPermission } from './authorization.js'
import { DocumentFiles } from './document-files.js'
import { readableValues } from './protocol-values.js'
import { type ProtocolPhotoSource, protocolPhotoSource, withPhotos } from './protocol-photos.js'
import { CurrentIdentity, type RequestIdentity } from './identity.js'
import { encodedFileName } from './content-disposition.js'

/** "Gewährleistung bis 05.11.2031: fünf Jahre ab der Abnahme (§ 634a Abs. 1 Nr. 2 BGB)." and the parts, where they end sooner (#310). */
export function warrantyNotes(
  values: Parameters<typeof acceptanceOf>[0],
  acceptedOn: IsoDate,
): readonly string[] {
  const acceptance = acceptanceOf(values)
  const terms = acceptance ? warrantyTerms(acceptedOn, acceptance, shippedRules) : null
  const day = (on: IsoDate) => `${on.slice(8, 10)}.${on.slice(5, 7)}.${on.slice(0, 4)}`

  if (acceptance?.result === 'refused') {
    return ['Abnahme verweigert: die Gewährleistung beginnt nicht.']
  }

  return terms === null
    ? []
    : [
        `Gewährleistung bis ${day(terms.whole.endsOn)}: ${yearsText(terms.whole.years)} ab der Abnahme (${terms.whole.source}).`,
        ...(terms.parts === null
          ? []
          : [
              `Für wartungsbedürftige Teile ohne übertragene Wartung bis ${day(terms.parts.endsOn)}: ${yearsText(terms.parts.years)} (${terms.parts.source}).`,
            ]),
      ]
}

/**
 * The PDF of a filled form (#78), the test protocol of #79 first.
 *
 * Under the right of the installation it hangs on, like its circuit chart;
 * the test of an appliance of the register under the same (#303). A photo a
 * field names is on the page for whoever may see the files (#817); in a draft
 * only one of the files of what was tested, in a signed protocol the file it
 * names wherever it hangs now (opengewerk#934).
 * Printed on every request out of the record and kept nowhere: a signed
 * protocol does not change, and everything it depends on is in it.
 */
@Controller('form-records')
export class FormRecordsController {
  constructor(
    private readonly database: Database,
    private readonly files: DocumentFiles,
    @Inject(RENDERER) private readonly render: Renderer,
  ) {}

  @Get(':id/pdf')
  @RequiresPermission('installation.read')
  async print(
    @CurrentIdentity() identity: RequestIdentity,
    @Param('id') id: string,
    @Res({ passthrough: true }) response: Response,
  ): Promise<StreamableFile> {
    if (!isUuid(id)) {
      throw new NotFoundException()
    }

    const gathered = await this.database.forTenant(
      identity,
      async (tx): Promise<PrintedProtocol & { readonly source: ProtocolPhotoSource }> => {
        const [record] = await tx
          .select()
          .from(formRecords)
          .where(and(eq(formRecords.id, id as never), isNull(formRecords.deletedAt)))
        const definition = record
          ? tradeForms.definitionFor(record.definitionKey, record.definitionVersion)
          : null

        if (!record || !definition) {
          throw new NotFoundException()
        }

        const [installation] = record.installationId
          ? await tx.select().from(installations).where(eq(installations.id, record.installationId))
          : []
        const [appliance] = record.applianceId
          ? await tx.select().from(appliances).where(eq(appliances.id, record.applianceId))
          : []
        // A form of a job alone is its acceptance (#310): the job is what it
        // is about, and it prints only for whoever may see jobs. The site
        // only for whoever may see sites (GHSA-3j7w-89qg-mfxh).
        const ofJob = !record.installationId && !record.applianceId && record.jobId !== null

        if (ofJob && !isAllowed(identity, 'job.read')) {
          throw new ForbiddenException(missingPermission('job.read'))
        }

        const [job] =
          ofJob && record.jobId ? await tx.select().from(jobs).where(eq(jobs.id, record.jobId)) : []
        const siteId = installation?.siteId ?? appliance?.siteId ?? job?.siteId
        const [site] =
          siteId && isAllowed(identity, 'site.read')
            ? await tx.select().from(sites).where(eq(sites.id, siteId))
            : []
        const [letterhead] = await tx
          .select({ companyName: letterheads.companyName, phone: letterheads.phone })
          .from(letterheads)
          .where(eq(letterheads.tenantId, identity.tenantId))
        const [tenant] = await tx.select({ name: tenants.name }).from(tenants)
        const companyName = letterhead?.companyName ?? null
        const values = readFormValues(record.values) ?? {}
        // A signed test is worked out of the facts it was signed with
        // (opengewerk#954), a draft out of the appliance as it is now.
        const facts = appliance
          ? ((record.status === 'signed' ? readApplianceFacts(record.applianceFacts) : null) ?? {
              protectionClass: appliance.protectionClass,
              cordLengthMilli: appliance.cordLengthMilli,
              cordCrossSectionMilli: appliance.cordCrossSectionMilli,
              heatingPowerWatts: appliance.heatingPowerWatts,
            })
          : null
        return {
          source: await protocolPhotoSource(tx, identity, record, definition, values),
          definition,
          values: readableValues(definition, values, identity),
          performedOn: record.performedOn as IsoDate,
          status: record.status as FormRecordStatus,
          keeper: {
            name: present(companyName) ? companyName : (tenant?.name ?? ''),
            phone: letterhead?.phone ?? null,
          },
          installation:
            installation?.designation ??
            (appliance && facts
              ? applianceSubject({ ...appliance, ...facts })
              : job
                ? [job.designation, job.number].filter(present).join(', ')
                : ''),
          appliance: facts,
          site: site
            ? [site.designation, ...addressLines(site, 'DE')].filter(present).join(', ')
            : '',
          rules: tradeRules,
          notes:
            definition.purpose === 'acceptance'
              ? warrantyNotes(readFormValues(record.values) ?? {}, record.performedOn as IsoDate)
              : [],
        }
      },
    )

    const { source, ...printed } = gathered
    const protocol = await withPhotos(this.files, printed, source)
    let bytes: Uint8Array

    try {
      bytes = await this.render(protocolPrintJob(protocol), identity)
    } catch (error) {
      if (error instanceof RendererUnavailableError) {
        throw new ServiceUnavailableException(error.message)
      }

      throw new BadGatewayException(error instanceof Error ? error.message : String(error))
    }

    const name =
      `${protocol.definition.title} ${protocol.installation} ${protocol.performedOn}.pdf`.replaceAll(
        /[/:*?"<>|]+/g,
        '-',
      )

    response.setHeader('Cache-Control', 'no-store')

    return new StreamableFile(Buffer.from(bytes), {
      type: 'application/pdf',
      disposition: `inline; filename="Protokoll.pdf"; filename*=UTF-8''${encodedFileName(name)}`,
      length: bytes.byteLength,
    })
  }
}
