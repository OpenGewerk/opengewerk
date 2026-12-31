import { createHash } from 'node:crypto'

import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  Inject,
  NotFoundException,
  Param,
  PayloadTooLargeException,
  Post,
  Put,
  Query,
  Req,
  ServiceUnavailableException,
  StreamableFile,
  UnprocessableEntityException,
  UnsupportedMediaTypeException,
} from '@nestjs/common'
import {
  businessNameProblem,
  defaultLetterPaperLayout,
  type FileId,
  ibanIsValid,
  largestLetterPaperBytes,
  largestLogoBytes,
  type LetterheadField,
  letterheadFieldLabels,
  letterheadFields,
  type LetterPaperLayout,
  letterPaperLayoutProblem,
  letterPaperMediaTypes,
  logoMediaTypes,
  sameLetterPaperLayout,
  type TenantId,
} from '@opengewerk/domain'
import {
  AcceptsBody,
  bodyReads,
  Database,
  FILE_SCANNER,
  FILE_STORE,
  type FileScanner,
  INFECTED_FILES,
  type InfectedFileHandler,
  isMailAddress,
  noMailAddress,
  scanBeforeStoring,
  fileRowFor,
  type FileStorage,
  lockFileNaming,
  type TenantTransaction,
  UploadLimits,
} from '@opengewerk/platform-server'
import { and, eq, ne } from 'drizzle-orm'
import type { Request } from 'express'

import { files, letterheads, tenants } from '../database/schema/index.js'
import { issuerOf } from '../documents/content.js'
import { checkLetterPaper } from '../documents/letter-paper.js'
import { LetterPaperRefused, pictureMediaType } from '../documents/letter-paper-image.js'
import { sampleDocument } from '../documents/sample-document.js'
import { treatmentOn } from '../documents/treatment.js'
import { todayInGermany } from '../today.js'
import { RequiresPermission } from './authorization.js'
import { DocumentFiles } from './document-files.js'
import { CurrentIdentity, type RequestIdentity } from './identity.js'

/** The longest a single field may be. A letterhead line, not a letter. */
const longestField = 300

/** What an upload of a picture says when it is refused, and how much of it is read. */
interface PictureLimits {
  readonly largestBytes: number
  /** For a body that is no picture at all, or none. */
  readonly expected: string
  readonly tooLarge: string
  readonly wrongFormat: string
  /** What else the picture has to pass, once the scanner let it through. */
  readonly check?: (bytes: Uint8Array) => Promise<void>
}

const logoLimits: PictureLimits = {
  largestBytes: largestLogoBytes,
  expected: 'Das Logo wird als Bild geschickt, als PNG oder JPEG, mit dem passenden Content-Type.',
  tooLarge:
    `Das Logo ist größer als ${String(largestLogoBytes / 1_000_000)} MB. Ein Logo für den ` +
    'Briefkopf kommt mit einem Bruchteil davon aus.',
  wrongFormat: 'Das Logo muss ein PNG- oder JPEG-Bild sein.',
}

const paperLimits: PictureLimits = {
  largestBytes: largestLetterPaperBytes,
  expected:
    'Das Briefpapier wird als Bild geschickt, als PNG oder JPEG, mit dem passenden Content-Type.',
  tooLarge:
    `Das Briefpapier ist größer als ${String(largestLetterPaperBytes / 1_000_000)} MB. Mit 300 ` +
    'dpi, oder als JPEG statt als PNG, wird die Datei kleiner.',
  wrongFormat: 'Das Briefpapier muss ein PNG- oder JPEG-Bild sein.',
  check: async (bytes) => {
    try {
      await checkLetterPaper(bytes)
    } catch (error) {
      if (error instanceof LetterPaperRefused) {
        throw new UnprocessableEntityException(error.message)
      }

      throw error
    }
  },
}

/** A letter paper of a business as its row keeps it: the file and the layout. */
interface KeptPaper {
  readonly fileId: FileId
  readonly sha256: string
  readonly mediaType: string
  readonly sizeBytes: number
  readonly layout: LetterPaperLayout
}

interface KeptPapers {
  readonly active: KeptPaper | null
  readonly draft: KeptPaper | null
}

/**
 * A layout out of a request, checked and made anew from the fields it has, so
 * that nothing else somebody sends along is kept.
 */
function layoutFrom(value: unknown): LetterPaperLayout {
  const problem = letterPaperLayoutProblem(value)

  if (problem !== null) {
    throw new BadRequestException(problem)
  }

  const { version, pages, followingPagesTopMm, senderLine, footerRaiseMm } =
    value as LetterPaperLayout

  return { version, pages, followingPagesTopMm, senderLine, footerRaiseMm }
}

/**
 * The letter paper somebody had before their eyes when they pressed the
 * button: its picture by its hash and the whole layout. What a button does
 * holds only for that one; with any of it changed since by somebody else, it
 * is refused.
 */
interface SeenPaper {
  readonly sha256: string
  readonly layout: LetterPaperLayout
}

function seenFrom(body: unknown): SeenPaper {
  const seen = (body as { seen?: unknown } | null | undefined)?.seen as
    { sha256?: unknown; layout?: unknown } | null | undefined

  if (typeof seen?.sha256 !== 'string' || letterPaperLayoutProblem(seen.layout) !== null) {
    throw new BadRequestException('Es fehlt, welcher Stand des Briefpapiers gemeint ist.')
  }

  return { sha256: seen.sha256, layout: layoutFrom(seen.layout) }
}

/** Refuses what was meant for another letter paper than the one that is there now. */
function requireSeen(paper: KeptPaper, seen: SeenPaper, refusal = changedMeanwhile): void {
  if (paper.sha256 !== seen.sha256 || !sameLetterPaperLayout(paper.layout, seen.layout)) {
    throw new ConflictException(refusal)
  }
}

// The screen reads the new state by itself, which may fail: both sentences
// have to be right either way.
const changedMeanwhile =
  'Das Briefpapier wurde inzwischen geändert, deshalb ist jetzt nichts passiert. Bitte den neuen ' +
  'Stand und seine Vorschau ansehen und dann noch einmal entscheiden. Ist er hier nicht zu sehen, ' +
  'die Seite neu laden.'

const changedBeforePreview =
  'Das Briefpapier wurde inzwischen geändert. Bitte den neuen Stand ansehen und die Vorschau dann ' +
  'noch einmal öffnen. Ist er hier nicht zu sehen, die Seite neu laden.'

/** A value that comes as JSON in the address, or undefined where it cannot be read. */
function fromAddress(asked: unknown): unknown {
  try {
    // Given twice, it is a list and no text.
    return typeof asked === 'string' ? JSON.parse(asked) : undefined
  } catch {
    return undefined
  }
}

/**
 * The layout a preview is asked for, or null for the one that is kept. It
 * comes as JSON in the address, because looking at a preview changes nothing
 * and stays a GET.
 */
function previewedLayout(asked: unknown): LetterPaperLayout | null {
  if (asked === undefined) {
    return null
  }

  const layout = fromAddress(asked)

  if (layout === undefined) {
    throw new BadRequestException('Die Einstellungen für die Vorschau sind nicht lesbar.')
  }

  return layoutFrom(layout)
}

const noDraft = 'Es gibt keinen Entwurf eines Briefpapiers.'
const noPaper = 'Für diesen Betrieb ist kein Briefpapier hinterlegt.'

/**
 * Reads a letterhead from a request body, field by field.
 *
 * Every field is replaced: a field that is left out or empty becomes empty,
 * because the screen sends the whole letterhead and an empty field there
 * means "nothing here". The country is the exception and falls back to DE,
 * like everywhere else an address is kept.
 */
function letterheadFrom(body: unknown): Record<LetterheadField, string | null> {
  if (typeof body !== 'object' || body === null) {
    throw new BadRequestException('Es wurde kein Objekt übergeben.')
  }

  const source = body as Record<string, unknown>
  const read = {} as Record<LetterheadField, string | null>

  for (const field of letterheadFields) {
    const value = source[field]

    if (value !== undefined && value !== null && typeof value !== 'string') {
      throw new BadRequestException(`„${letterheadFieldLabels[field]}“ muss ein Text sein.`)
    }

    const trimmed = typeof value === 'string' ? value.trim() : ''

    if (trimmed.length > longestField) {
      throw new BadRequestException(
        `„${letterheadFieldLabels[field]}“ ist länger als ${String(longestField)} Zeichen, für einen Briefkopf zu lang.`,
      )
    }

    read[field] = trimmed === '' ? null : trimmed
  }

  const country = (read.country ?? 'DE').toUpperCase()

  if (!/^[A-Z]{2}$/.test(country)) {
    throw new BadRequestException(
      'Das Land wird als Kürzel mit zwei Buchstaben angegeben, etwa DE oder AT.',
    )
  }

  // It stands on every document and takes the answers to every message.
  if (read.email !== null && !isMailAddress(read.email)) {
    throw new BadRequestException(noMailAddress(read.email))
  }

  if (read.iban !== null && !ibanIsValid(read.iban)) {
    throw new BadRequestException(
      'Die IBAN stimmt nicht, ihre Länge oder ihre Prüfziffern passen nicht. Meistens ist beim ' +
        'Abtippen ein Zeichen verrutscht.',
    )
  }

  return { ...read, country }
}

/**
 * The name of the business, when the body brings one (#276).
 *
 * It travels with the letterhead because the screen shows it in the same card,
 * beside the name for the documents, which falls back to it. Left out, it stays
 * as it is: unlike a field of the letterhead it cannot be empty, the top bar
 * and the choice of business show it.
 */
function businessNameFrom(body: unknown): string | undefined {
  const value = (body as Record<string, unknown>)['businessName']

  if (value === undefined) {
    return undefined
  }

  if (typeof value !== 'string') {
    throw new BadRequestException('„Name des Betriebs“ muss ein Text sein.')
  }

  const problem = businessNameProblem(value)

  if (problem !== null) {
    throw new BadRequestException(problem)
  }

  return value.trim()
}

/**
 * Takes the locks in the order an upload of a logo takes them (#1388): the
 * tenant's chain of the log, under which it keeps the file, and then the one
 * row of the letterhead. A change that took the row first and the chain with
 * its entry in the log would wait for the upload while the upload waits for
 * it, and PostgreSQL would end one of the two.
 */
function lockAsAnUpload(tx: TenantTransaction, identity: RequestIdentity): Promise<void> {
  return lockFileNaming(tx, identity.tenantId)
}

/**
 * The letterhead of the business, its logo, since #276 the name of the
 * business itself, and since #1411 its letter paper.
 *
 * Under the settings rights and not the document ones. Reading belongs to the
 * office as well, because it writes the documents the letterhead ends up on;
 * changing it belongs to whoever answers for the business, since the tax
 * number and the bank account on every invoice come from here.
 */
@Controller('settings/letterhead')
export class LetterheadController {
  constructor(
    private readonly database: Database,
    @Inject(FILE_STORE) private readonly store: FileStorage,
    private readonly limits: UploadLimits,
    @Inject(FILE_SCANNER) private readonly scanner: FileScanner,
    @Inject(INFECTED_FILES) private readonly infected: { readonly handle?: InfectedFileHandler },
    private readonly prints: DocumentFiles,
  ) {}

  /** The businesses whose preview is being printed right now. */
  private readonly previewing = new Set<TenantId>()

  /**
   * The letterhead as it stands, and the name of the business. An empty
   * company name prints that one, and the screen shows it as the placeholder
   * so nobody wonders what an empty field will do.
   */
  private async view(tx: TenantTransaction, tenantId: TenantId) {
    const [tenant] = await tx
      .select({ name: tenants.name })
      .from(tenants)
      .where(eq(tenants.id, tenantId))
    const [row] = await tx.select().from(letterheads).where(eq(letterheads.tenantId, tenantId))

    const fields = Object.fromEntries(
      letterheadFields.map((field) => [field, row?.[field] ?? (field === 'country' ? 'DE' : null)]),
    ) as Record<LetterheadField, string | null>

    let logo: { readonly mediaType: string; readonly sizeBytes: number } | null = null

    if (row?.logoFileId) {
      const [file] = await tx
        .select({ mediaType: files.mediaType, sizeBytes: files.sizeBytes })
        .from(files)
        .where(eq(files.id, row.logoFileId))

      logo = file ?? null
    }

    const { active, draft } = await this.papers(tx, tenantId)

    return {
      ...fields,
      businessName: tenant?.name ?? '',
      logo,
      paper: { active: paperView(active), draft: paperView(draft) },
    }
  }

  /**
   * The letter papers of a business, the one in use and the draft. With
   * `lock` its row stays as it is until the transaction ends, so that two
   * people who press at the same moment come one after the other.
   */
  private async papers(
    tx: TenantTransaction,
    tenantId: TenantId,
    { lock = false }: { readonly lock?: boolean } = {},
  ): Promise<KeptPapers> {
    const query = tx.select().from(letterheads).where(eq(letterheads.tenantId, tenantId))
    const [row] = await (lock ? query.for('update') : query)
    const kept = async (
      fileId: FileId | null | undefined,
      layout: LetterPaperLayout | null | undefined,
    ): Promise<KeptPaper | null> => {
      if (!fileId || !layout) {
        return null
      }

      const [file] = await tx
        .select({
          sha256: files.sha256,
          mediaType: files.mediaType,
          sizeBytes: files.sizeBytes,
        })
        .from(files)
        .where(eq(files.id, fileId))

      return file ? { ...file, fileId, layout } : null
    }

    return {
      active: await kept(row?.paperFileId, row?.paperLayout),
      draft: await kept(row?.paperDraftFileId, row?.paperDraftLayout),
    }
  }

  @Get()
  @RequiresPermission('settings.read')
  read(@CurrentIdentity() identity: RequestIdentity) {
    return this.database.forTenant(identity, (tx) => this.view(tx, identity.tenantId))
  }

  @Put()
  @RequiresPermission('settings.write')
  async write(@CurrentIdentity() identity: RequestIdentity, @Body() body: unknown) {
    const values = letterheadFrom(body)
    const businessName = businessNameFrom(body)

    return this.database.forTenant(identity, async (tx) => {
      await lockAsAnUpload(tx, identity)

      // Only when it changed, so that saving the letterhead leaves no entry
      // about the name in the log. The trigger writes the one it does leave,
      // with the person and the right from this transaction.
      if (businessName !== undefined) {
        await tx
          .update(tenants)
          .set({ name: businessName, updatedAt: new Date() })
          .where(and(eq(tenants.id, identity.tenantId), ne(tenants.name, businessName)))
      }

      await tx
        .insert(letterheads)
        .values({ ...values, country: values.country ?? 'DE', tenantId: identity.tenantId })
        .onConflictDoUpdate({
          target: letterheads.tenantId,
          set: { ...values, country: values.country ?? 'DE', updatedAt: new Date() },
        })

      return this.view(tx, identity.tenantId)
    })
  }

  /**
   * The logo, as the image itself, for the settings screen to show. PNG or
   * JPEG and nothing that could carry script, see `logoMediaTypes`.
   */
  @Get('logo')
  @RequiresPermission('settings.read')
  @Header('Cache-Control', 'no-store')
  @Header('X-Content-Type-Options', 'nosniff')
  async logo(@CurrentIdentity() identity: RequestIdentity): Promise<StreamableFile> {
    const file = await this.database.forTenant(identity, async (tx) => {
      const [row] = await tx
        .select({ sha256: files.sha256, mediaType: files.mediaType })
        .from(letterheads)
        .innerJoin(files, eq(files.id, letterheads.logoFileId))
        .where(eq(letterheads.tenantId, identity.tenantId))

      return row
    })

    if (!file) {
      throw new NotFoundException('Für diesen Betrieb ist kein Logo hinterlegt.')
    }

    return new StreamableFile(Buffer.from(await this.store.get(file.sha256)), {
      type: file.mediaType,
      disposition: 'inline',
    })
  }

  /**
   * Replaces the logo. The body is the image itself, sent with its media
   * type, and it is the one route that takes a body other than JSON
   * (`AcceptsBody`).
   *
   * The route reads the body itself, after the guards, as it comes and
   * without unpacking it. A parser in front of the route read and unpacked it
   * for anybody who sent an image type, before it was asked who sent it.
   */
  @Put('logo')
  @RequiresPermission('settings.write')
  @AcceptsBody(logoMediaTypes, logoLimits.expected)
  async uploadLogo(@CurrentIdentity() identity: RequestIdentity, @Req() request: Request) {
    const { blob, mediaType } = await this.receive(identity, request, logoLimits)

    return this.database.forTenant(identity, async (tx) => {
      const fileId = await fileRowFor(tx, identity.tenantId, blob, mediaType)

      await tx
        .insert(letterheads)
        .values({ tenantId: identity.tenantId, logoFileId: fileId })
        .onConflictDoUpdate({
          target: letterheads.tenantId,
          set: { logoFileId: fileId, updatedAt: new Date() },
        })

      return this.view(tx, identity.tenantId)
    })
  }

  /**
   * Takes the logo off the letterhead. The file stays in the store: a
   * document issued with it has it in its snapshot and prints it forever.
   */
  @Delete('logo')
  @RequiresPermission('settings.write')
  removeLogo(@CurrentIdentity() identity: RequestIdentity) {
    return this.database.forTenant(identity, async (tx) => {
      await lockAsAnUpload(tx, identity)

      await tx
        .update(letterheads)
        .set({ logoFileId: null, updatedAt: new Date() })
        .where(eq(letterheads.tenantId, identity.tenantId))

      return this.view(tx, identity.tenantId)
    })
  }

  /**
   * Takes in a picture somebody sends, the logo and the letter paper alike:
   * within the limits, looked at by its bytes, past the virus scanner, and
   * into the store. One way for both, so that neither misses a check the
   * other has.
   */
  private async receive(identity: RequestIdentity, request: Request, limits: PictureLimits) {
    // The body keeps its place in the limits of reading until the scanner is
    // done with it, as with every file (#340).
    const { bytes, mediaType } = await bodyReads.holding(
      request,
      limits.largestBytes,
      async (body) => {
        if (body === null) {
          throw new PayloadTooLargeException(limits.tooLarge)
        }

        if (body.byteLength === 0) {
          throw new UnsupportedMediaTypeException(limits.expected)
        }

        if (body.byteLength > limits.largestBytes) {
          throw new PayloadTooLargeException(limits.tooLarge)
        }

        const bytes = new Uint8Array(body.buffer, body.byteOffset, body.byteLength)
        const mediaType = pictureMediaType(bytes)

        if (mediaType === null) {
          throw new UnsupportedMediaTypeException(limits.wrongFormat)
        }

        // Within what an hour allows and the room the volume keeps, like every
        // file somebody sends.
        // The time of the scan starts before the first look at the room (#340).
        const since = performance.now()
        const counted = await this.limits.admit(identity, bytes.byteLength)

        // Through the virus scanner like every file from outside (#340).
        await scanBeforeStoring(
          this.scanner,
          identity,
          {
            sha256: createHash('sha256').update(bytes).digest('hex'),
            sizeBytes: bytes.byteLength,
            mediaType,
          },
          bytes,
          this.infected.handle,
          counted,
          since,
        )

        await limits.check?.(bytes)

        return { bytes, mediaType }
      },
    )

    // Into the store first, then the rows, for the same reason as with a PDF:
    // the other order could leave a row pointing at a file nobody wrote.
    return { blob: await this.store.put(bytes), mediaType }
  }

  /**
   * A made up document on the draft, or on the paper in use when there is no
   * draft, printed the way a real one is. With `layout` it is laid out as
   * asked instead of as kept, which is how the settings show a change before
   * it is made. `seen` is the letter paper it is asked for, as for a change.
   * Nothing of it is kept. One at a time for a business: each takes the
   * renderer everybody waits for. It stands before the route of the picture,
   * whose address would take its own.
   */
  @Get('paper/preview')
  @RequiresPermission('settings.write')
  @Header('Cache-Control', 'no-store')
  async previewPaper(
    @CurrentIdentity() identity: RequestIdentity,
    @Query('seen') shownThere: unknown,
    @Query('layout') asked: unknown,
  ): Promise<StreamableFile> {
    // Before the place for a preview is taken, which a refusal must not keep.
    const seen = seenFrom({ seen: fromAddress(shownThere) })
    const layout = previewedLayout(asked)

    if (this.previewing.has(identity.tenantId)) {
      throw new ServiceUnavailableException(
        'Für diesen Betrieb entsteht gerade schon eine Vorschau. Bitte gleich noch einmal versuchen.',
      )
    }

    this.previewing.add(identity.tenantId)

    try {
      const today = todayInGermany()
      const sample = await this.database.forTenant(identity, async (tx) => {
        const { active, draft } = await this.papers(tx, identity.tenantId)
        const shown = draft ?? active

        if (shown === null) {
          throw new ConflictException(noPaper)
        }

        requireSeen(shown, seen, changedBeforePreview)

        const { fileId, sha256, mediaType } = shown

        return sampleDocument(
          {
            ...(await issuerOf(tx, identity.tenantId)),
            paper: { fileId, sha256, mediaType, layout: layout ?? shown.layout },
          },
          today,
          await treatmentOn(tx, false, today),
        )
      })
      const pdf = await this.prints.print(sample, identity)

      return new StreamableFile(Buffer.from(pdf), {
        type: 'application/pdf',
        disposition: 'inline; filename="Vorschau Briefpapier.pdf"',
        length: pdf.byteLength,
      })
    } finally {
      this.previewing.delete(identity.tenantId)
    }
  }

  /**
   * The letter paper in use or the draft, as the image itself, for the
   * settings screen. The hash in the address of the screen only keeps two
   * pictures apart; what comes back is always the one that is there.
   */
  @Get('paper/:which')
  @RequiresPermission('settings.read')
  @Header('Cache-Control', 'no-store')
  @Header('X-Content-Type-Options', 'nosniff')
  async paper(
    @CurrentIdentity() identity: RequestIdentity,
    @Param('which') which: string,
  ): Promise<StreamableFile> {
    if (which !== 'active' && which !== 'draft') {
      throw new NotFoundException()
    }

    const paper = await this.database.forTenant(
      identity,
      async (tx) => (await this.papers(tx, identity.tenantId))[which],
    )

    if (paper === null) {
      throw new NotFoundException(which === 'draft' ? noDraft : noPaper)
    }

    return new StreamableFile(Buffer.from(await this.store.get(paper.sha256)), {
      type: paper.mediaType,
      disposition: 'inline',
    })
  }

  /**
   * Takes in a letter paper as the draft, in place of the draft before it.
   * The one in use stays in use until the draft is activated. The new draft
   * takes the layout of the draft before it, or else of the one in use, so
   * that a new picture of the same paper needs nothing set again.
   */
  @Put('paper/draft')
  @RequiresPermission('settings.write')
  @AcceptsBody(letterPaperMediaTypes, paperLimits.expected)
  async uploadPaper(@CurrentIdentity() identity: RequestIdentity, @Req() request: Request) {
    const { blob, mediaType } = await this.receive(identity, request, paperLimits)

    return this.database.forTenant(identity, async (tx) => {
      // Before the row, which stays locked from here on.
      await lockAsAnUpload(tx, identity)

      const { active, draft: before } = await this.papers(tx, identity.tenantId, { lock: true })
      const draft = {
        paperDraftFileId: await fileRowFor(tx, identity.tenantId, blob, mediaType),
        paperDraftLayout: before?.layout ?? active?.layout ?? defaultLetterPaperLayout,
      }

      await tx
        .insert(letterheads)
        .values({ tenantId: identity.tenantId, ...draft })
        .onConflictDoUpdate({
          target: letterheads.tenantId,
          set: { ...draft, updatedAt: new Date() },
        })

      return this.view(tx, identity.tenantId)
    })
  }

  /**
   * Changes the layout of the draft. Without one, the paper in use becomes
   * the draft with the new layout: what is in use never changes without
   * somebody activating it.
   */
  @Put('paper/layout')
  @RequiresPermission('settings.write')
  changePaperLayout(@CurrentIdentity() identity: RequestIdentity, @Body() body: unknown) {
    const seen = seenFrom(body)
    const layout = layoutFrom((body as Record<string, unknown>)['layout'])

    return this.changePaper(identity, ({ active, draft }) => {
      const base = draft ?? active

      if (base === null) {
        throw new ConflictException(noPaper)
      }

      requireSeen(base, seen)

      return { paperDraftFileId: base.fileId, paperDraftLayout: layout }
    })
  }

  /** Puts the draft to use for every document written from now on. */
  @Post('paper/activate')
  @HttpCode(200)
  @RequiresPermission('settings.write')
  activatePaper(@CurrentIdentity() identity: RequestIdentity, @Body() body: unknown) {
    const seen = seenFrom(body)

    return this.changePaper(identity, ({ draft }) => {
      if (draft === null) {
        throw new ConflictException(noDraft)
      }

      requireSeen(draft, seen)

      return {
        paperFileId: draft.fileId,
        paperLayout: draft.layout,
        paperDraftFileId: null,
        paperDraftLayout: null,
      }
    })
  }

  /** Drops the draft. What is in use stays in use. */
  @Post('paper/discard')
  @HttpCode(200)
  @RequiresPermission('settings.write')
  discardPaper(@CurrentIdentity() identity: RequestIdentity, @Body() body: unknown) {
    const seen = seenFrom(body)

    return this.changePaper(identity, ({ draft }) => {
      if (draft === null) {
        throw new ConflictException(noDraft)
      }

      requireSeen(draft, seen)

      return { paperDraftFileId: null, paperDraftLayout: null }
    })
  }

  /**
   * Takes the letter paper out of use: new documents have name and logo at
   * the top again. The file stays for the documents that name it, and a draft
   * stays a draft.
   */
  @Post('paper/remove')
  @HttpCode(200)
  @RequiresPermission('settings.write')
  removePaper(@CurrentIdentity() identity: RequestIdentity, @Body() body: unknown) {
    const seen = seenFrom(body)

    return this.changePaper(identity, ({ active }) => {
      if (active === null) {
        throw new ConflictException(noPaper)
      }

      requireSeen(active, seen)

      return { paperFileId: null, paperLayout: null }
    })
  }

  /** One change of the letter papers, decided on what the locked row says. */
  private changePaper(
    identity: RequestIdentity,
    decide: (papers: KeptPapers) => Partial<typeof letterheads.$inferInsert>,
  ) {
    return this.database.forTenant(identity, async (tx) => {
      await lockAsAnUpload(tx, identity)

      const change = decide(await this.papers(tx, identity.tenantId, { lock: true }))

      await tx
        .update(letterheads)
        .set({ ...change, updatedAt: new Date() })
        .where(eq(letterheads.tenantId, identity.tenantId))

      return this.view(tx, identity.tenantId)
    })
  }
}

/** What the settings screen learns of a letter paper. */
function paperView(paper: KeptPaper | null) {
  return (
    paper && {
      sha256: paper.sha256,
      mediaType: paper.mediaType,
      sizeBytes: paper.sizeBytes,
      layout: paper.layout,
    }
  )
}
