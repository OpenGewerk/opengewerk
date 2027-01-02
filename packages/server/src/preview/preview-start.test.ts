import { createServer } from 'node:net'
import type { AddressInfo } from 'node:net'

import { Database } from '@opengewerk/platform-server'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { connect, resetToMigrated, testDatabaseUrl } from '../database/test-database.js'

/**
 * The start of the preview where the practice bank is not there (#1461). On
 * the database of the tests and without the sample data, which have a test of
 * their own: here it is about what is left of a start that failed.
 */

vi.mock('./sample-data.js', () => ({
  plantSampleData: () => Promise.resolve(),
  dunningSampleSubject: '',
}))
vi.mock('./preview-database.js', async (original) => ({
  ...(await original<typeof import('./preview-database.js')>()),
  previewDatabaseUrl: () => testDatabaseUrl(),
  preparePreviewDatabase: async () => {
    const admin = await connect()

    await resetToMigrated()

    return admin
  },
  dateSampleYears: () => Promise.resolve(),
  plantInquiry: () => Promise.resolve(),
  dateDunningSamples: () => Promise.resolve(),
}))

/** Takes a port for a moment and says which, or that it is not to be had. */
const port = (wanted = 0) =>
  new Promise<number>((resolve, reject) => {
    const server = createServer()

    server.once('error', reject)
    server.listen(wanted, '127.0.0.1', () => {
      const { port: got } = server.address() as AddressInfo

      server.close(() => {
        resolve(got)
      })
    })
  })

afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  process.exitCode = undefined
})

describe('a start of the preview that fails', () => {
  it('gives its port and its database back where no practice bank answers, and says so', async () => {
    const own = await port()
    const said = vi.spyOn(console, 'error').mockImplementation(() => undefined)

    // Closed in truth, and then it fails: the message is still about the bank.
    const close = Database.prototype.close
    const closed = vi.spyOn(Database.prototype, 'close').mockImplementation(async function (
      this: Database,
    ) {
      await close.call(this)

      throw new Error('The database did not close.')
    })

    vi.stubEnv('PREVIEW_PORT', String(own))
    vi.stubEnv('PREVIEW_BANK_URL', `http://127.0.0.1:${String(await port())}/`)
    await import('./preview.js')

    expect(said.mock.calls).toEqual([[expect.stringMatching(/antwortet keine Übungsbank/)]])
    expect(process.exitCode).toBe(1)
    expect(closed).toHaveBeenCalledOnce()
    await expect(port(own)).resolves.toBe(own)
  })
})
