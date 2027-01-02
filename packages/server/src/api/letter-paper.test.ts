import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  decodePDFRawStream,
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFName,
  PDFNumber,
  PDFRawStream,
} from '@cantoo/pdf-lib'
import type { INestApplication } from '@nestjs/common'
import { Test } from '@nestjs/testing'
import { defaultLetterPaperLayout, type LetterPaperLayout } from '@opengewerk/domain'
import {
  Database,
  type FileScanner,
  type FileStorage,
  FileStore,
  newId,
  type PrintJob,
  type Renderer,
  RendererUnavailableError,
  UploadLimits,
} from '@opengewerk/platform-server'
import type { Pool } from 'pg'
import request from 'supertest'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  applicationDatabaseUrl,
  connect,
  resetToMigrated,
  shipRoles,
} from '../database/test-database.js'
import { jpegPicture, pngPicture } from '../documents/test-pictures.js'
import { withCallInstructions } from '../mail/attachments.js'
import { todayInGermany } from '../today.js'
import { ApiModule } from './api.module.js'
import { DocumentFiles } from './document-files.js'
import { binary } from './test-binary.js'
import { waitingFor } from './test-hold.js'
import { as, testIdentities as identities } from './test-identity.js'
import { invoiceable, issuableDraft, readyToInvoice } from './test-invoice.js'

/**
 * The letter paper of a business (#1411), through HTTP: who may do what in
 * which state, and which paper a document comes out on. The stand in for the
 * renderer prints empty pages, two of them, so that the paper under them is
 * the real one; the pictures differ in their width, which is how a test tells
 * them apart. What Chromium makes of the pages is tested against the real
 * renderer in `letter-paper.test.ts` beside the template.
 */

const north = { id: newId<'tenant'>(), name: 'Elektro Nord GmbH' }
const south = { id: newId<'tenant'>(), name: 'Elektro Süd GmbH' }

const pictureA = jpegPicture()
const pictureB = jpegPicture({ width: 2481 })

let admin: Pool
let database: Database
let app: INestApplication
let storageRoot: string
let customerId: string
let full = false
let renderer: 'working' | 'missing' | 'held' = 'working'
let release: () => void = () => undefined

const jobs: PrintJob[] = []

const standIn: Renderer = async (job) => {
  if (renderer === 'missing') {
    throw new RendererUnavailableError('Der Renderer antwortet nicht.')
  }

  if (renderer === 'held') {
    await new Promise<void>((resolve) => {
      release = resolve
    })
  }

  jobs.push(job)

  const document = await PDFDocument.create()

  document.addPage([595.92, 841.92])
  document.addPage([595.92, 841.92])

  return document.save()
}

const scanner: FileScanner = {
  switchedOn: true,
  scan: (bytes) => {
    const text = Buffer.from(bytes.subarray(-20)).toString('latin1')

    return text.includes('STUMM')
      ? Promise.resolve({
          state: 'failed',
          reason: 'Der Scanner antwortet nicht.',
          reached: false,
        })
      : Promise.resolve(
          text.includes('VIRUS')
            ? { state: 'infected', signature: 'Probe-Signatur' }
            : { state: 'clean' },
        )
  },
  available: () => Promise.resolve(true),
}

const owner = (tenant = north.id) => as(tenant, 'owner')
const office = (tenant = north.id) => as(tenant, 'office')

function http() {
  return request(app.getHttpServer())
}

const root = '/settings/letterhead/paper'

interface Paper {
  readonly sha256: string
  readonly layout: LetterPaperLayout
}

interface Papers {
  readonly active: Paper | null
  readonly draft: Paper | null
}

const hashOf = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')

function upload(picture: Buffer, who = owner(), type = 'image/jpeg') {
  return http()
    .put(`${root}/draft`)
    .set('x-test-identity', who)
    .set('content-type', type)
    .send(picture)
}

async function papers(who = owner()): Promise<Papers> {
  const answer = await http().get('/settings/letterhead').set('x-test-identity', who).expect(200)

  return (answer.body as { paper: Papers }).paper
}

const seenOf = ({ sha256, layout }: Paper) => ({ seen: { sha256, layout } })

/** A layout with what a letter paper starts with where nothing else is said. */
const laidOut = (layout: Partial<LetterPaperLayout> = {}): LetterPaperLayout => ({
  ...defaultLetterPaperLayout,
  ...layout,
})

const seenAt = (picture: Uint8Array, layout: Partial<LetterPaperLayout> = {}) => ({
  seen: { sha256: hashOf(picture), layout: laidOut(layout) },
})

function decide(what: 'activate' | 'discard' | 'remove', body: object, who = owner()) {
  return http().post(`${root}/${what}`).set('x-test-identity', who).send(body)
}

function setLayout(layout: unknown, body: object, who = owner()) {
  return http()
    .put(`${root}/layout`)
    .set('x-test-identity', who)
    .send({ ...body, layout })
}

function setTop(top: unknown, body: object, who = owner()) {
  return setLayout({ ...defaultLetterPaperLayout, followingPagesTopMm: top }, body, who)
}

/** With `query` as it stands behind the question mark of the address. */
function previewWith(query: string, who = owner()) {
  return http()
    .get(`${root}/preview${query}`)
    .set('x-test-identity', who)
    .buffer(true)
    .parse(binary)
}

const inAddress = (value: unknown) => encodeURIComponent(JSON.stringify(value))

/** A preview of the letter paper somebody has seen, as it is kept or laid out like `layout`. */
const preview = ({ seen }: { readonly seen: Paper }, layout?: unknown, who = owner()) =>
  previewWith(
    `?seen=${inAddress(seen)}${layout === undefined ? '' : `&layout=${inAddress(layout)}`}`,
    who,
  )

/** Puts a picture to use, laid out as its draft starts out or as said. */
async function use(picture: Buffer, layout?: Partial<LetterPaperLayout>): Promise<void> {
  await upload(picture).expect(200)

  if (layout) {
    await setLayout(laidOut(layout), seenOf((await papers()).draft as Paper)).expect(200)
  }

  await decide('activate', seenOf((await papers()).draft as Paper)).expect(200)
}

/** What a print says about the layout: the rules for the page, the sender, the footer, the margins. */
const layoutOf = (job: PrintJob | undefined) => ({
  pages: job?.html.match(/@page[^}]*\}/g),
  sender: job?.html.includes('.sender { visibility: hidden; }'),
  footer: job?.footerHtml,
  margin: job?.margin,
})

/** Every setting away from what a letter paper starts with. */
const elsewhere: LetterPaperLayout = {
  version: 1,
  pages: 'first',
  followingPagesTopMm: 52,
  senderLine: false,
  footerRaiseMm: 8,
}

const messageOf = (answer: { body: unknown }) =>
  Buffer.isBuffer(answer.body)
    ? String((JSON.parse(answer.body.toString()) as { message: string }).message)
    : (answer.body as { message: string }).message

/** The width of the picture under each page, or null for a page without. */
async function widths(pdf: Uint8Array): Promise<(number | null)[]> {
  const document = await PDFDocument.load(pdf)

  return document.getPages().map((page) => {
    const picture = page.node
      .Resources()
      ?.lookupMaybe(PDFName.of('XObject'), PDFDict)
      ?.lookup(PDFName.of('OpenGewerkPaper'))
    const contents = page.node.Contents()

    if (!(picture instanceof PDFRawStream) || !(contents instanceof PDFArray)) {
      return null
    }

    const first = contents.lookup(0)

    // Drawn, and before anything else, not only among the resources.
    expect(
      first instanceof PDFRawStream &&
        Buffer.from(decodePDFRawStream(first).decode()).toString('latin1'),
    ).toContain('/OpenGewerkPaper Do')

    return picture.dict.lookup(PDFName.of('Width'), PDFNumber).asNumber()
  })
}

async function issued(fields: Record<string, unknown> = {}): Promise<string> {
  const id = await issuableDraft(app, office(), customerId, fields)

  await http().post(`/documents/${id}/issue`).set('x-test-identity', office()).expect(201)

  return id
}

function pdfOf(id: string) {
  return http()
    .get(`/documents/${id}/pdf`)
    .set('x-test-identity', office())
    .buffer(true)
    .parse(binary)
}

/** The hash of the letter paper a written document names, or null. */
async function paperNamedBy(id: string): Promise<string | null> {
  const { rows } = await admin.query<{ paper: string | null }>(
    `select content #>> '{issuer,paper,sha256}' as paper from document_snapshots where document_id = $1`,
    [id],
  )

  expect(rows).toHaveLength(1)

  return rows[0]?.paper ?? null
}

async function printedOn(id: string): Promise<(number | null)[]> {
  return widths((await pdfOf(id).expect(200)).body as Buffer)
}

beforeAll(async () => {
  admin = await connect()
  await resetToMigrated()
  await admin.query('insert into tenants (id, name) values ($1, $2), ($3, $4)', [
    north.id,
    north.name,
    south.id,
    south.name,
  ])
  await readyToInvoice(admin, north.id)
  // What a ZUGFeRD PDF asks of a business.
  await admin.query("update letterheads set vat_id = 'DE123456789' where tenant_id = $1", [
    north.id,
  ])

  storageRoot = mkdtempSync(join(tmpdir(), 'opengewerk-letter-paper-'))
  database = Database.connect(applicationDatabaseUrl())

  const kept = new FileStore(storageRoot)
  const store: FileStorage = {
    put: (bytes) => kept.put(bytes),
    get: (sha256) => kept.get(sha256),
    freeBytes: () => Promise.resolve(full ? 0 : Number.MAX_SAFE_INTEGER),
  }

  const built = await Test.createTestingModule({
    imports: [
      ApiModule.create(database, identities, {
        files: store,
        limits: new UploadLimits(store),
        renderer: standIn,
        scanner,
      }),
    ],
  }).compile()

  app = built.createNestApplication()
  await app.listen(0, '127.0.0.1')

  const created = await http()
    .post('/customers')
    .set('x-test-identity', office())
    .send({ kind: 'private', name: 'Familie Berg', ...invoiceable })
    .expect(201)

  customerId = (created.body as { id: string }).id
})

afterAll(async () => {
  await app.close()
  await database.close()
  await admin.end()
  rmSync(storageRoot, { recursive: true, force: true })
})

/** Every test starts with neither a paper in use nor a draft. */
beforeEach(async () => {
  renderer = 'working'
  full = false
  await admin.query(
    `update letterheads set paper_file_id = null, paper_layout = null,
            paper_draft_file_id = null, paper_draft_layout = null`,
  )
  // What an hour of uploads allows is not what these tests are about.
  await admin.query('delete from file_uploads')
})

describe('a letter paper somebody uploads', () => {
  it.each([
    ['PNG', 'image/png', pngPicture()],
    ['JPEG', 'image/jpeg', pictureA],
  ])('is kept as a draft and not used, as a %s', async (_, type, picture) => {
    await upload(picture, owner(), type).expect(200)

    expect(await papers()).toEqual({
      active: null,
      draft: {
        sha256: hashOf(picture),
        mediaType: type,
        sizeBytes: picture.byteLength,
        layout: {
          version: 1,
          pages: 'all',
          followingPagesTopMm: 45,
          senderLine: true,
          footerRaiseMm: 0,
        },
      },
    })

    const image = await http()
      .get(`${root}/draft`)
      .set('x-test-identity', office())
      .buffer(true)
      .parse(binary)
      .expect(200)

    expect(image.headers['content-type']).toBe(type)
    expect(image.headers['cache-control']).toBe('no-store')
    expect(image.headers['x-content-type-options']).toBe('nosniff')
    expect(Buffer.compare(image.body as Buffer, picture)).toBe(0)
  })

  it('belongs to the owner, and is seen by the office of the same business alone', async () => {
    await upload(pictureA, office()).expect(403)
    await upload(pictureA).expect(200)

    const seen = seenAt(pictureA)

    await setTop(50, seen, office()).expect(403)
    await decide('activate', seen, office()).expect(403)
    await decide('discard', seen, office()).expect(403)
    await decide('remove', seen, office()).expect(403)
    await preview(seenAt(pictureA), undefined, office()).expect(403)

    // The office sees every setting, and may set none.
    expect((await papers(office())).draft).toMatchObject({
      sha256: hashOf(pictureA),
      layout: defaultLetterPaperLayout,
    })
    expect(await papers(owner(south.id))).toEqual({ active: null, draft: null })
    await http().get(`${root}/draft`).set('x-test-identity', owner(south.id)).expect(404)
    await http().get(`${root}/anderes`).set('x-test-identity', owner()).expect(404)
    await preview(seenAt(pictureA), undefined, owner(south.id)).expect(409)
    await decide('activate', seen, owner(south.id)).expect(409)

    expect(await papers()).toMatchObject({ active: null, draft: { sha256: hashOf(pictureA) } })
  })

  it('is refused for what it is, and nothing is kept', async () => {
    const cases: [Buffer, number, string][] = [
      [Buffer.from('%PDF-1.7 kein Bild'), 415, 'PNG- oder JPEG'],
      [Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'), 415, 'PNG- oder JPEG'],
      [Buffer.from('nur ein Text, der sich Bild nennt'), 415, 'PNG- oder JPEG'],
      [pictureA.subarray(0, 50_000), 422, 'beschädigt'],
      [jpegPicture({ components: 4 }), 422, 'CMYK'],
      [jpegPicture({ orientation: 6 }), 422, 'Drehvermerk'],
    ]

    for (const [picture, status, sentence] of cases) {
      const refused = await upload(picture).expect(status)

      expect(messageOf(refused)).toContain(sentence)
      expect(
        existsSync(
          join(
            storageRoot,
            hashOf(picture).slice(0, 2),
            hashOf(picture).slice(2, 4),
            hashOf(picture),
          ),
        ),
      ).toBe(false)
    }

    expect(await papers()).toEqual({ active: null, draft: null })
  })

  it('may have two megabytes and not one byte more', async () => {
    // Bytes behind the end of the picture, as some programs leave them.
    const filled = (size: number) =>
      Buffer.concat([pictureA, Buffer.alloc(size - pictureA.byteLength)])
    const refused = await upload(filled(2_000_001)).expect(413)

    expect(messageOf(refused)).toContain('größer als 2 MB')
    expect(await papers()).toEqual({ active: null, draft: null })

    await upload(filled(2_000_000)).expect(200)
  })

  it('goes past the virus scanner and needs room, like the logo', async () => {
    const infected = await upload(Buffer.concat([pictureA, Buffer.from('VIRUS')])).expect(422)

    expect(messageOf(infected)).toContain('Probe-Signatur')

    await upload(Buffer.concat([pictureA, Buffer.from('STUMM')])).expect(503)

    full = true
    await upload(pictureA).expect(507)
    full = false

    expect(await papers()).toEqual({ active: null, draft: null })
  })
})

describe('the states of a letter paper', () => {
  it('begin with nothing, where only an upload is possible', async () => {
    const seen = seenAt(pictureA)

    await setTop(50, seen).expect(409)
    await decide('activate', seen).expect(409)
    await decide('discard', seen).expect(409)
    await decide('remove', seen).expect(409)
    await preview(seen).expect(409)
  })

  it('go from a draft into use, which empties the draft', async () => {
    await upload(pictureA).expect(200)
    // Uploaded again, the draft is replaced.
    await upload(pictureB).expect(200)
    await setTop(60, seenAt(pictureB)).expect(200)
    // Of a draft alone there is nothing to take out of use.
    await decide('remove', seenAt(pictureB, { followingPagesTopMm: 60 })).expect(409)

    const answer = await decide('activate', seenAt(pictureB, { followingPagesTopMm: 60 })).expect(
      200,
    )

    expect((answer.body as { paper: Papers }).paper).toMatchObject({
      active: { sha256: hashOf(pictureB), layout: { version: 1, followingPagesTopMm: 60 } },
      draft: null,
    })

    // Nothing to activate or to drop any more.
    await decide('activate', seenAt(pictureB, { followingPagesTopMm: 60 })).expect(409)
    await decide('discard', seenAt(pictureB, { followingPagesTopMm: 60 })).expect(409)
  })

  it('take the room of the paper in use over to a new picture', async () => {
    await upload(pictureA).expect(200)
    await setTop(70, seenAt(pictureA)).expect(200)
    await decide('activate', seenAt(pictureA, { followingPagesTopMm: 70 })).expect(200)
    await upload(pictureB).expect(200)

    expect(await papers()).toMatchObject({
      active: { sha256: hashOf(pictureA), layout: { followingPagesTopMm: 70 } },
      draft: { sha256: hashOf(pictureB), layout: { followingPagesTopMm: 70 } },
    })
  })

  it('take the layout of the draft over to the picture that takes its place', async () => {
    await use(pictureA, { followingPagesTopMm: 70 })
    await upload(pictureA).expect(200)
    await setLayout(elsewhere, seenAt(pictureA, { followingPagesTopMm: 70 })).expect(200)
    await upload(pictureB).expect(200)

    expect(await papers()).toMatchObject({
      active: { sha256: hashOf(pictureA), layout: laidOut({ followingPagesTopMm: 70 }) },
      draft: { sha256: hashOf(pictureB), layout: elsewhere },
    })
  })

  it('keep the room while the paper is on the first page alone, for when it is on all again', async () => {
    await upload(pictureA).expect(200)

    const wide = { followingPagesTopMm: 52 }

    await setLayout(laidOut(wide), seenAt(pictureA)).expect(200)
    await setLayout(laidOut({ ...wide, pages: 'first' }), seenAt(pictureA, wide)).expect(200)
    expect((await papers()).draft?.layout).toEqual(laidOut({ ...wide, pages: 'first' }))
    await preview(seenAt(pictureA, { ...wide, pages: 'first' })).expect(200)
    expect(jobs.at(-1)?.html).toContain('@page { margin: 15mm')

    await setLayout(laidOut(wide), seenAt(pictureA, { ...wide, pages: 'first' })).expect(200)
    await preview(seenAt(pictureA, wide)).expect(200)
    expect(jobs.at(-1)?.html).toContain('@page { margin: 52mm')
  })

  it('make a draft of the paper in use when its room is changed', async () => {
    await use(pictureA)
    await setTop(30, seenAt(pictureA)).expect(200)

    expect(await papers()).toMatchObject({
      active: { sha256: hashOf(pictureA), layout: { followingPagesTopMm: 45 } },
      draft: { sha256: hashOf(pictureA), layout: { followingPagesTopMm: 30 } },
    })
  })

  it('keep the paper in use when the draft is dropped, and the draft when the paper goes', async () => {
    await use(pictureA)
    await upload(pictureB).expect(200)
    await decide('discard', seenAt(pictureB)).expect(200)
    expect(await papers()).toMatchObject({ active: { sha256: hashOf(pictureA) }, draft: null })

    await upload(pictureB).expect(200)
    await decide('remove', seenAt(pictureA)).expect(200)
    expect(await papers()).toMatchObject({ active: null, draft: { sha256: hashOf(pictureB) } })
  })

  it('take a room between 15 and 80 mm', async () => {
    await upload(pictureA).expect(200)

    for (const refused of [14, 81, 45.5, '45', null]) {
      const answer = await setTop(refused, seenAt(pictureA)).expect(400)

      expect(messageOf(answer)).toContain('zwischen 15 und 80 mm')
    }

    await setTop(15, seenAt(pictureA)).expect(200)
    await setTop(80, seenAt(pictureA, { followingPagesTopMm: 15 })).expect(200)
    expect((await papers()).draft?.layout.followingPagesTopMm).toBe(80)
  })

  it('take a layout that is whole and nothing else, with a sentence for what is wrong', async () => {
    await upload(pictureA).expect(200)

    const without = (field: keyof LetterPaperLayout) =>
      Object.fromEntries(Object.entries(elsewhere).filter(([name]) => name !== field))

    for (const [layout, sentence] of [
      ...[-1, 21, 4.5, 'viel', '', null, true].map((raise) => [
        { ...elsewhere, footerRaiseMm: raise },
        '0 bis 20 mm',
      ]),
      [{ ...elsewhere, pages: 'last' }, 'nur auf Seite 1'],
      [{ ...elsewhere, senderLine: 'nein' }, 'Absenderzeile'],
      [{ ...elsewhere, version: 2 }, 'Fassung'],
      [without('version'), 'Fassung'],
      [without('pages'), 'nur auf Seite 1'],
      [without('followingPagesTopMm'), 'zwischen 15 und 80 mm'],
      [without('senderLine'), 'Absenderzeile'],
      [without('footerRaiseMm'), '0 bis 20 mm'],
      [undefined, 'fehlen'],
      ['viel', 'fehlen'],
    ] as [unknown, string][]) {
      const refused = await setLayout(layout, seenAt(pictureA)).expect(400)

      expect(messageOf(refused), JSON.stringify(layout)).toContain(sentence)
    }

    expect((await papers()).draft?.layout).toEqual(defaultLetterPaperLayout)

    // What it does not know is not kept.
    await setLayout({ ...elsewhere, mehr: 'davon' }, seenAt(pictureA)).expect(200)
    expect((await papers()).draft?.layout).toEqual(elsewhere)

    for (const footerRaiseMm of [0, 20]) {
      await setLayout(
        { ...elsewhere, footerRaiseMm },
        seenOf((await papers()).draft as Paper),
      ).expect(200)
    }
  })

  it.each([
    ['pages', 'first'],
    ['followingPagesTopMm', 46],
    ['senderLine', false],
    ['footerRaiseMm', 1],
  ] as const)('change nothing when only %s is another by now', async (field, value) => {
    await use(pictureA)
    await upload(pictureB).expect(200)

    const old = { active: seenAt(pictureA), draft: seenAt(pictureB) }
    const now = laidOut({ [field]: value })

    // Somebody else changes this one setting of both.
    await admin.query(
      'update letterheads set paper_layout = $1, paper_draft_layout = $1 where tenant_id = $2',
      [JSON.stringify(now), north.id],
    )

    for (const answer of [
      await decide('activate', old.draft),
      await decide('discard', old.draft),
      await setLayout(elsewhere, old.draft),
      await decide('remove', old.active),
    ]) {
      expect(answer.status).toBe(409)
      expect(messageOf(answer)).toContain('inzwischen geändert')
    }

    expect(await papers()).toMatchObject({
      active: { sha256: hashOf(pictureA), layout: now },
      draft: { sha256: hashOf(pictureB), layout: now },
    })
    await decide('activate', seenAt(pictureB, now)).expect(200)
  })

  it('change only for what was on the screen', async () => {
    await use(pictureA)
    await upload(pictureA).expect(200)

    const seen = seenOf((await papers()).draft as Paper)

    // Somebody else uploads another picture in the meantime.
    await upload(pictureB).expect(200)

    for (const answer of [
      await decide('activate', seen),
      await decide('discard', seen),
      await setTop(50, seen),
      // The picture is right, the room is not.
      await decide('activate', seenAt(pictureB, { followingPagesTopMm: 50 })),
      await decide('remove', seenAt(pictureB)),
    ]) {
      expect(answer.status).toBe(409)
      expect(messageOf(answer)).toContain('inzwischen geändert')
    }

    await decide('activate', {}).expect(400)
    // The picture without the layout is not what was on the screen either.
    await decide('activate', { seen: { sha256: hashOf(pictureB) } }).expect(400)
    expect(await papers()).toMatchObject({
      active: { sha256: hashOf(pictureA), layout: { followingPagesTopMm: 45 } },
      draft: { sha256: hashOf(pictureB), layout: { followingPagesTopMm: 45 } },
    })
  })

  it.each([
    ['paper', 'letterheads_paper_whole'],
    ['paper_draft', 'letterheads_paper_draft_whole'],
  ])(
    'are held by the database: %s with its whole layout, or neither',
    async (which, constraint) => {
      await use(pictureA)
      await upload(pictureA).expect(200)

      const set = (layout: unknown) =>
        admin.query(`update letterheads set ${which}_layout = $1::jsonb where tenant_id = $2`, [
          JSON.stringify(layout),
          north.id,
        ])

      // Each wrong one is off in one field from a layout that is taken.
      for (const fine of [
        elsewhere,
        defaultLetterPaperLayout,
        { ...elsewhere, followingPagesTopMm: 15, footerRaiseMm: 0 },
        { ...elsewhere, followingPagesTopMm: 80, footerRaiseMm: 20 },
      ]) {
        await set(fine)
      }

      const wrong: Readonly<Record<keyof LetterPaperLayout, readonly unknown[]>> = {
        version: [2, '1', null],
        pages: ['last', null, 1, true],
        followingPagesTopMm: [14, 81, 45.5, '45', null, true],
        senderLine: ['true', 1, null],
        footerRaiseMm: [-1, 21, 4.5, '8', null, true],
      }

      for (const [field, values] of Object.entries(wrong)) {
        const { [field as keyof LetterPaperLayout]: _, ...without } = elsewhere

        for (const layout of [
          without,
          ...values.map((value) => ({ ...elsewhere, [field]: value })),
        ]) {
          await expect(set(layout), JSON.stringify(layout)).rejects.toThrow(`"${constraint}"`)
        }
      }

      for (const change of [`${which}_layout = null`, `${which}_file_id = null`]) {
        await expect(
          admin.query(`update letterheads set ${change} where tenant_id = $1`, [north.id]),
          change,
        ).rejects.toThrow(`"${constraint}"`)
      }

      for (const layout of [{}, null, [], 'viel']) {
        await expect(set(layout), JSON.stringify(layout)).rejects.toThrow(`"${constraint}"`)
      }
    },
  )
})

describe('a change of the letter paper', () => {
  const draftOf = async () => seenOf((await papers()).draft as Paper)

  it.each([
    ['uploaded', () => Promise.resolve(upload(pictureB))],
    ['laid out anew', async () => setTop(60, await draftOf())],
    ['activated', async () => decide('activate', await draftOf())],
    ['dropped', async () => decide('discard', await draftOf())],
    ['taken away', async () => decide('remove', seenOf((await papers()).active as Paper))],
  ])('has the upload of a logo go through while it is %s (#1388)', async (_what, change) => {
    await use(pictureA)
    await upload(pictureB).expect(200)

    // What an upload does: the lock of the files first, then the row.
    const logo = await admin.connect()

    try {
      await logo.query('begin')
      await logo.query("select set_config('app.tenant_id', $1, true)", [north.id])
      await logo.query('select public.file_naming_lock($1::uuid)', [north.id])

      const pid = Number(
        (await logo.query<{ pid: number }>('select pg_backend_pid() as pid')).rows[0]?.pid,
      )
      const changed = change().then((answer) => answer.status)

      await vi.waitFor(async () => {
        const waiting = await admin.query(
          'select 1 from pg_stat_activity where $1 = any (pg_blocking_pids(pid))',
          [pid],
        )

        expect(waiting.rows).toHaveLength(1)
      })
      await logo.query("update letterheads set city = 'Bremen' where tenant_id = $1", [north.id])
      await logo.query('commit')
      expect(await changed).toBe(200)
    } finally {
      await logo.query('rollback')
      logo.release()
    }
  })
})

describe('the preview', () => {
  it('shows the draft on two pages with the letterhead of the business, and keeps nothing', async () => {
    const count = async () =>
      (await admin.query<{ n: number }>('select count(*)::int as n from files')).rows[0]?.n

    await use(pictureA)
    expect(await widths((await preview(seenAt(pictureA)).expect(200)).body as Buffer)).toEqual([
      2480, 2480,
    ])

    await upload(pictureB).expect(200)
    await setTop(33, seenAt(pictureB)).expect(200)

    const files = await count()
    const answer = await preview(seenAt(pictureB, { followingPagesTopMm: 33 })).expect(200)

    expect(answer.headers['content-type']).toBe('application/pdf')
    expect(answer.headers['cache-control']).toBe('no-store')
    expect(await widths(answer.body as Buffer)).toEqual([2481, 2481])

    const job = jobs.at(-1)

    expect(job?.html).toContain('@page { margin: 33mm')
    expect(job?.html).toContain('keine echte Rechnung')
    expect(job?.footerHtml).toContain('Steuernummer 22/815/08154')
    expect(await count()).toBe(files)
    // New documents still come out on the paper in use.
    expect(await printedOn(await issued())).toEqual([2480, 2480])
  })

  it('treats the tax as on a real document, also for a small business', async () => {
    await upload(pictureA).expect(200)
    await preview(seenAt(pictureA)).expect(200)
    expect(jobs.at(-1)?.html).toContain('19 %')
    expect(jobs.at(-1)?.html).not.toContain('§ 19 UStG')

    await admin.query(
      `insert into tenant_parameters (tenant_id, key, valid_from, unit, value)
       values ($1, 'small_business.claimed', '2026-01-01', 'flag', 1)`,
      [north.id],
    )

    try {
      await preview(seenAt(pictureA)).expect(200)
      expect(jobs.at(-1)?.html).not.toContain('19 %')
      expect(jobs.at(-1)?.html).toContain('§ 19 UStG')
    } finally {
      await admin.query(
        "delete from tenant_parameters where tenant_id = $1 and key = 'small_business.claimed'",
        [north.id],
      )
    }
  })

  it('shows settings nobody kept yet, and the document looks the same once they are in use', async () => {
    const count = async () =>
      (await admin.query<{ n: number }>('select count(*)::int as n from files')).rows[0]?.n

    await use(pictureA)
    await upload(pictureB).expect(200)

    const [before, files] = [await papers(), await count()]
    const shown = await widths(
      (await preview(seenAt(pictureB), elsewhere).expect(200)).body as Buffer,
    )
    const previewed = layoutOf(jobs.at(-1))

    expect(shown).toEqual([2481, null])
    expect(previewed).toMatchObject({
      pages: [
        '@page { margin: 15mm 20mm 40mm 20mm; }',
        '@page :first { margin-top: 15mm; }',
        '@page without-paper { margin-top: 15mm; }',
      ],
      sender: true,
      margin: { bottom: '40mm' },
    })
    expect(previewed.footer).toContain('padding: 3mm 20mm 8mm;')

    // Nothing of it is kept, and a document of now knows nothing of it.
    expect(await papers()).toEqual(before)
    expect(await count()).toBe(files)
    expect(await printedOn(await issued())).toEqual([2480, 2480])
    expect(layoutOf(jobs.at(-1))).toMatchObject({ sender: false, margin: { bottom: '32mm' } })

    await setLayout(elsewhere, seenAt(pictureB)).expect(200)
    await decide('activate', seenAt(pictureB, elsewhere)).expect(200)
    expect(await printedOn(await issued())).toEqual(shown)
    expect(layoutOf(jobs.at(-1))).toEqual(previewed)
  })

  it('refuses settings it cannot read or that are out of bounds, before it takes the place of one', async () => {
    await upload(pictureA).expect(200)

    const printed = jobs.length
    const seen = `?seen=${inAddress(seenAt(pictureA).seen)}`
    const whole = inAddress(elsewhere)
    const refuseAll = async () => {
      for (const [query, sentence] of [
        [`${seen}&layout={`, 'nicht lesbar'],
        [`${seen}&layout=`, 'nicht lesbar'],
        [`${seen}&layout=${whole}&layout=${whole}`, 'nicht lesbar'],
        [`${seen}&layout=null`, 'fehlen'],
        [`${seen}&layout=45`, 'fehlen'],
        [`${seen}&layout=${inAddress({ ...elsewhere, footerRaiseMm: 21 })}`, '0 bis 20 mm'],
        [`${seen}&layout=${inAddress({ ...elsewhere, pages: 'last' })}`, 'nur auf Seite 1'],
        // And without saying which letter paper it is meant for.
        ['', 'welcher Stand'],
        [`?layout=${whole}`, 'welcher Stand'],
        [`?seen={&layout=${whole}`, 'welcher Stand'],
        [`?seen=null&layout=${whole}`, 'welcher Stand'],
        [`${seen}&${seen.slice(1)}&layout=${whole}`, 'welcher Stand'],
        [`?seen=${inAddress({ sha256: hashOf(pictureA) })}&layout=${whole}`, 'welcher Stand'],
      ] as const) {
        expect(messageOf(await previewWith(query).expect(400)), query).toContain(sentence)
      }
    }

    await refuseAll()
    expect(jobs).toHaveLength(printed)

    // Also while another is on its way, which has the one place there is.
    renderer = 'held'

    const first = preview(seenAt(pictureA), elsewhere).then((answer) => answer.status)

    await vi.waitFor(async () => {
      expect((await preview(seenAt(pictureA), elsewhere)).status).toBe(503)
    })
    await refuseAll()
    renderer = 'working'
    await vi.waitFor(async () => {
      release()
      expect(await Promise.race([first, new Promise((done) => setTimeout(done, 20))])).toBe(200)
    })
    await preview(seenAt(pictureA), elsewhere).expect(200)
  })

  it('is refused for a letter paper that is not the one there any more, and prints nothing', async () => {
    await upload(pictureA).expect(200)

    const seen = seenAt(pictureA)

    // Somebody else changes a setting, and then the picture.
    await setTop(33, seen).expect(200)

    const printed = jobs.length

    expect(messageOf(await preview(seen, elsewhere).expect(409))).toContain('inzwischen geändert')
    await upload(pictureB).expect(200)
    expect(messageOf(await preview(seen, elsewhere).expect(409))).toContain('inzwischen geändert')
    expect(jobs).toHaveLength(printed)

    // It keeps no place either: the one that is there now is shown.
    await preview(seenAt(pictureB, { followingPagesTopMm: 33 }), elsewhere).expect(200)
  })

  it('says why there is none while the renderer is missing or busy with one, and the draft stays', async () => {
    await upload(pictureA).expect(200)

    renderer = 'missing'
    expect(messageOf(await preview(seenAt(pictureA)).expect(503))).toContain(
      'Der Renderer antwortet nicht',
    )

    renderer = 'held'

    const first = preview(seenAt(pictureA)).then((answer) => answer.status)

    await vi.waitFor(async () => {
      expect(messageOf(await preview(seenAt(pictureA)).expect(503))).toContain(
        'gerade schon eine Vorschau',
      )
    })
    renderer = 'working'
    await vi.waitFor(async () => {
      release()
      expect(await Promise.race([first, new Promise((done) => setTimeout(done, 20))])).toBe(200)
    })

    await preview(seenAt(pictureA)).expect(200)
    expect((await papers()).draft?.sha256).toBe(hashOf(pictureA))
  })
})

describe('a document', () => {
  it('knows nothing of the settings of a draft while no letter paper is in use', async () => {
    const id = await issued()

    await pdfOf(id).expect(200)

    const plain = jobs.at(-1)

    await upload(pictureA).expect(200)
    await setLayout(elsewhere, seenAt(pictureA)).expect(200)
    expect(await printedOn(await issued())).toEqual([null, null])
    expect(layoutOf(jobs.at(-1))).toEqual(layoutOf(plain))
    expect(jobs.at(-1)?.html).not.toContain('@page')
  })

  it('keeps all settings of the day it was issued, printed before they change or after', async () => {
    await use(pictureA, elsewhere)

    const [printed, waiting] = [await issued(), await issued()]
    const kept = (await pdfOf(printed).expect(200)).body as Buffer
    const then = layoutOf(jobs.at(-1))

    await setLayout(
      laidOut({ followingPagesTopMm: 60, footerRaiseMm: 20 }),
      seenAt(pictureA, elsewhere),
    ).expect(200)
    await decide('activate', seenOf((await papers()).draft as Paper)).expect(200)

    // Printed for the first time only now.
    expect(await printedOn(waiting)).toEqual([2480, null])
    expect(layoutOf(jobs.at(-1))).toEqual(then)
    expect(Buffer.compare((await pdfOf(printed).expect(200)).body as Buffer, kept)).toBe(0)

    // And one of now goes by all four of today.
    expect(await printedOn(await issued())).toEqual([2480, 2480])
    expect(layoutOf(jobs.at(-1))).toMatchObject({ sender: false, margin: { bottom: '52mm' } })
    expect(jobs.at(-1)?.html).toContain('@page { margin: 60mm 20mm 52mm 20mm; }')
  })

  it('keeps name and logo until the draft is activated, and has them back once the paper goes', async () => {
    await upload(pictureA).expect(200)
    expect(await printedOn(await issued())).toEqual([null, null])
    expect(jobs.at(-1)?.html).toContain('<div class="company">')

    await decide('activate', seenAt(pictureA)).expect(200)
    expect(await printedOn(await issued())).toEqual([2480, 2480])
    expect(jobs.at(-1)?.html).not.toContain('<div class="company">')
    expect(jobs.at(-1)?.footerHtml).toContain('Steuernummer 22/815/08154')

    await decide('remove', seenAt(pictureA)).expect(200)
    expect(await printedOn(await issued())).toEqual([null, null])
    expect(jobs.at(-1)?.html).toContain('<div class="company">')
  })

  it('comes out on the paper of the day it was issued, however late it is printed', async () => {
    await use(pictureA)

    const first = await issued()

    await upload(pictureB).expect(200)
    // B is a draft: A is still the one in use.
    expect(await printedOn(await issued())).toEqual([2480, 2480])

    await decide('activate', seenAt(pictureB)).expect(200)
    expect(await printedOn(await issued())).toEqual([2481, 2481])
    expect(await printedOn(first)).toEqual([2480, 2480])

    // A cancellation is a new document, on the paper of today.
    const cancelled = await http()
      .post(`/documents/${first}/cancellation`)
      .set('x-test-identity', office())
      .send({})
    const id =
      (cancelled.body as { id?: string; cancellation?: { id: string } }).cancellation?.id ??
      (cancelled.body as { id: string }).id

    expect(cancelled.status).toBe(201)
    expect(id).not.toBe(first)
    expect(await printedOn(id)).toEqual([2481, 2481])
  })

  it('that is a signed report without a number comes out on the paper of the day it is printed', async () => {
    const report = await issuableDraft(app, office(), customerId, {
      kind: 'time_and_material_report',
    })

    // Signed as a signature from a device leaves it.
    await admin.query(
      `begin; set local session_replication_role = replica;
       insert into document_signatures (tenant_id, document_id, signer_name, signed_at, path, content_fingerprint)
         values ('${north.id}', '${report}', 'Karin Berg', '2026-09-15', 'M100,300L200,120', '${'d'.repeat(64)}');
       update documents set status = 'signed' where id = '${report}';
       commit;`,
    )

    expect(await printedOn(report)).toEqual([null, null])
    expect(jobs.at(-1)?.html).toContain('Karin Berg')
    expect(jobs.at(-1)?.html).toContain('folgt beim Festschreiben')

    await use(pictureA)
    expect(await printedOn(report)).toEqual([2480, 2480])

    await use(pictureB)
    expect(await printedOn(report)).toEqual([2481, 2481])
  })

  it('that reminds of an old invoice, or takes the reminder back, is on the paper of today', async () => {
    const on = (day: string) =>
      vi.useFakeTimers({ toFake: ['Date'], now: new Date(`${day}T10:00:00+02:00`) })

    try {
      on('2026-09-05')
      await use(pictureA)

      const invoice = await issued({
        documentDate: '2026-09-05',
        serviceUntil: '2026-09-04',
        paymentTermDays: 14,
      })

      // Overdue, and the letter paper is another one by now.
      on('2026-09-25')
      await use(pictureB)

      const draft = await http()
        .post('/dunning/notices')
        .set('x-test-identity', office())
        .send({ invoiceIds: [invoice] })
        .expect(201)
      const reminder = (draft.body as { id: string }).id

      await http()
        .post(`/documents/${reminder}/issue`)
        .set('x-test-identity', office())
        .send({})
        .expect(201)
      expect(await paperNamedBy(reminder)).toBe(hashOf(pictureB))
      expect(await printedOn(reminder)).toEqual([2481, 2481])

      const pictureC = jpegPicture({ width: 2483 })

      await use(pictureC)

      const cancelled = await http()
        .post(`/documents/${reminder}/cancellation`)
        .set('x-test-identity', office())
        .send({})
        .expect(201)
      const cancellation = cancelled.body as { id: string; kind: string }

      expect(cancellation.kind).toBe('dunning_cancellation')
      expect(await paperNamedBy(cancellation.id)).toBe(hashOf(pictureC))
      expect(await printedOn(cancellation.id)).toEqual([2483, 2483])

      // What was issued before keeps the paper of its day.
      expect(await paperNamedBy(reminder)).toBe(hashOf(pictureB))
      expect(await paperNamedBy(invoice)).toBe(hashOf(pictureA))
    } finally {
      vi.useRealTimers()
    }
  })

  // The counterpart of the logo in `document-pdf.test.ts`: the paper goes for
  // good after the letterhead was read and before the content is written.
  it.each([
    ['none, when none is in use any more', null, 2485],
    ['the one in use by then', pictureB, 2486],
  ])('names no letter paper that went meanwhile, but %s', async (_, next, width) => {
    const going = jpegPicture({ width })

    if (next !== null) {
      await upload(next).expect(200)
    }

    const follower = next === null ? null : hashOf(next)

    await use(going)

    // Of today: issuing does not date it anew, a write that would wait for the
    // deletion before the letterhead is read, and find the paper gone by then.
    const draft = await issuableDraft(app, office(), customerId, { documentDate: todayInGermany() })
    const taking = await admin.connect()

    try {
      await taking.query('begin')
      await taking.query('select public.file_named_by_a_value($1, $2)', [north.id, hashOf(going)])
      await taking.query('set local session_replication_role = replica')
      await taking.query(
        `update letterheads
            set paper_file_id = (select id from files where tenant_id = $1 and sha256 = $2),
                paper_layout = case when $2::text is null then null else paper_layout end
          where tenant_id = $1`,
        [north.id, follower],
      )
      await taking.query('delete from file_uploads where tenant_id = $1 and sha256 = $2', [
        north.id,
        hashOf(going),
      ])
      await taking.query('delete from files where tenant_id = $1 and sha256 = $2', [
        north.id,
        hashOf(going),
      ])

      const issuing = http()
        .post(`/documents/${draft}/issue`)
        .set('x-test-identity', office())
        .then((answer) => answer.status)

      await waitingFor(admin, taking, issuing)
      await taking.query('commit')
      expect(await issuing).toBe(201)
    } finally {
      await taking.query('rollback').catch(() => undefined)
      taking.release()
    }

    expect(await paperNamedBy(draft)).toBe(follower)
    expect(await printedOn(draft)).toEqual(next === null ? [null, null] : [2481, 2481])
  })

  it('that was printed before stays as it was kept, also inside its ZUGFeRD PDF', async () => {
    const business = await http()
      .post('/customers')
      .set('x-test-identity', office())
      .send({
        kind: 'business',
        isBusiness: true,
        name: 'Kramer GmbH',
        email: 'buero@kramer.example',
        ...invoiceable,
      })
      .expect(201)
    const id = await issuableDraft(app, office(), (business.body as { id: string }).id)

    await http().post(`/documents/${id}/issue`).set('x-test-identity', office()).expect(201)

    const kept = (await pdfOf(id).expect(200)).body as Buffer

    await use(pictureA)
    expect(Buffer.compare((await pdfOf(id).expect(200)).body as Buffer, kept)).toBe(0)

    const zugferd = await app
      .get(DocumentFiles)
      .issued({ tenantId: north.id, userId: 'test' }, id, 'zugferd')

    expect(await widths(zugferd.bytes)).toEqual([null, null])
  })

  it('keeps its paper through a deletion for good, and is printed on it afterwards', async () => {
    const paper = jpegPicture({ width: 2487 })
    // The same way out, for a picture no document names.
    const other = jpegPicture({ width: 2488 })

    await use(paper)

    const id = await issued()

    await upload(other).expect(200)
    await decide('discard', seenAt(other)).expect(200)
    await decide('remove', seenAt(paper)).expect(200)

    // A customer whose archive holds both pictures is erased, and with him go
    // the files of his archive that nothing else names.
    const created = await http()
      .post('/customers')
      .set('x-test-identity', office())
      .send({ kind: 'private', name: 'Karla Kern', ...invoiceable })
      .expect(201)
    const leaving = (created.body as { id: string }).id

    for (const picture of [paper, other]) {
      const { rows } = await admin.query<{ id: string }>(
        `insert into attachments (tenant_id, customer_id, title) values ($1, $2, 'Bild') returning id`,
        [north.id, leaving],
      )

      await admin.query(
        `insert into attachment_versions (tenant_id, attachment_id, sha256, file_name, media_type, size_bytes)
         values ($1, $2, $3, 'bild.jpg', 'image/jpeg', $4)`,
        [north.id, rows[0]?.id, hashOf(picture), picture.byteLength],
      )
    }

    // The database asks as well whether whoever erases leads the business.
    await shipRoles(admin, north.id)
    await admin.query(
      "insert into auth_users (id, name, email) values ('test', 'Lena Leitung', 'lena@nord.example')",
    )
    await admin.query(
      `insert into memberships (tenant_id, user_id, roles) values ($1, 'test', '{owner}')`,
      [north.id],
    )
    await http()
      .post('/privacy/requests')
      .set('x-test-identity', office())
      .send({ customerId: leaving, receivedOn: todayInGermany(), channel: 'email' })
      .expect(201)
    await http()
      .post('/privacy/erasures')
      .set('x-test-identity', owner())
      .send({ kind: 'customer', ids: [leaving] })
      .expect(201)

    const { rows: versions } = await admin.query(
      'select 1 from attachment_versions where sha256 = any($1)',
      [[hashOf(paper), hashOf(other)]],
    )
    const { rows: left } = await admin.query<{ sha256: string }>(
      'select sha256 from files where tenant_id = $1 and sha256 = any($2)',
      [north.id, [hashOf(paper), hashOf(other)]],
    )

    expect(versions).toEqual([])
    expect(left).toEqual([{ sha256: hashOf(paper) }])
    expect(await printedOn(id)).toEqual([2487, 2487])
  })

  it('is not printed without the paper it names, when that is damaged', async () => {
    const picture = jpegPicture({ width: 2482 })

    await use(picture)

    const id = await issued()
    const hash = hashOf(picture)
    const place = join(storageRoot, hash.slice(0, 2), hash.slice(2, 4), hash)
    const whole = readFileSync(place)

    writeFileSync(place, 'verändert')
    expect(messageOf(await pdfOf(id).expect(500))).toContain('Briefpapier dieses Belegs fehlt')

    rmSync(place)
    expect(messageOf(await pdfOf(id).expect(500))).toContain('Briefpapier dieses Belegs fehlt')
    expect(
      (await admin.query('select 1 from document_files where document_id = $1', [id])).rows,
    ).toEqual([])

    writeFileSync(place, whole)
    expect(await printedOn(id)).toEqual([2482, 2482])
  })
})

describe('the instructions', () => {
  it('of a quote are on the letter paper as a sheet of their own', async () => {
    await use(pictureA)

    const id = await issued({ kind: 'quote', serviceFrom: null, serviceUntil: null })
    const sheet = await http()
      .get(`/documents/${id}/instructions/3/pdf`)
      .set('x-test-identity', office())
      .buffer(true)
      .parse(binary)
      .expect(200)

    expect(await widths(sheet.body as Buffer)).toEqual([2480, 2480])
  })

  it('are a print of their own, whose first page has the paper that is on the first alone', async () => {
    await use(pictureA, elsewhere)

    const id = await issued({ kind: 'quote', serviceFrom: null, serviceUntil: null })
    const call = await http()
      .post('/jobs')
      .set('x-test-identity', office())
      .send({ customerId, kind: 'service', designation: 'Sicherung fällt' })
      .expect(201)

    for (const address of [
      `/documents/${id}/instructions/3/pdf`,
      `/jobs/${(call.body as { id: string }).id}/instructions/pdf`,
    ]) {
      const sheet = await http()
        .get(address)
        .set('x-test-identity', office())
        .buffer(true)
        .parse(binary)
        .expect(200)

      expect(await widths(sheet.body as Buffer)).toEqual([2480, null])
    }
  })

  it('of a service call are on it as well, printed and by mail', async () => {
    await use(pictureA)

    const call = await http()
      .post('/jobs')
      .set('x-test-identity', office())
      .send({ customerId, kind: 'service', designation: 'Sicherung fällt' })
      .expect(201)
    const jobId = (call.body as { id: string }).id
    const printed = await http()
      .get(`/jobs/${jobId}/instructions/pdf`)
      .set('x-test-identity', office())
      .buffer(true)
      .parse(binary)
      .expect(200)

    expect(await widths(printed.body as Buffer)).toEqual([2480, 2480])

    const attached = await withCallInstructions(app.get(DocumentFiles), database, () =>
      Promise.resolve([]),
    )({
      tenantId: north.id,
      jobId,
      customerId,
      documentId: null,
      earlyStartRequestId: null,
      createdAt: new Date(),
      kind: 'job_instructions',
    } as unknown as Parameters<ReturnType<typeof withCallInstructions>>[0])

    expect(await widths(attached[0]?.content as Uint8Array)).toEqual([2480, 2480])
  })
})
