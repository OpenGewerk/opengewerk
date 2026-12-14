import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { importFileBytes } from '@opengewerk/domain'
import { largestUnpackedBytes, scannerWaitMs } from '@opengewerk/platform-server'
import { describe, expect, it } from 'vitest'

/**
 * The limits of clamd in docker/scanner/clamd.conf against the largest files
 * the application takes (#340). Past a limit clamd reports the file and the
 * application refuses it for good, so a limit below what the application
 * takes would refuse a delivery it used to read in.
 */

const configuration = readFileSync(
  join(import.meta.dirname, '..', '..', '..', '..', 'docker', 'scanner', 'clamd.conf'),
  'utf8',
)

/** A size setting of clamd in bytes, as clamd reads `M`: mebibytes. */
function size(name: string): number {
  const found = new RegExp(`^${name} (\\d+)M$`, 'm').exec(configuration)

  if (!found?.[1]) {
    throw new Error(`clamd.conf sets no ${name}`)
  }

  return Number(found[1]) * 1024 * 1024
}

function number(name: string): number {
  const found = new RegExp(`^${name} (\\d+)$`, 'm').exec(configuration)

  if (!found?.[1]) {
    throw new Error(`clamd.conf sets no ${name}`)
  }

  return Number(found[1])
}

describe('the limits of the virus scanner', () => {
  it('reach past the largest file the application takes, packed and unpacked', () => {
    // A delivery of a supplier is the largest file there is; every other has 25 MB.
    const largestPacked = importFileBytes

    expect(size('StreamMaxLength')).toBeGreaterThan(largestPacked)
    expect(size('MaxFileSize')).toBeGreaterThan(Math.max(largestPacked, largestUnpackedBytes))
    expect(size('MaxScanSize')).toBeGreaterThan(largestPacked + largestUnpackedBytes)
    expect(configuration).toMatch(/^AlertExceedsMax yes$/m)
    // An archive behind a password is reported and refused, not passed as clean.
    expect(configuration).toMatch(/^AlertEncryptedArchive yes$/m)
  })

  it('end a scan before the application stops waiting for it', () => {
    expect(number('MaxScanTime')).toBeLessThan(scannerWaitMs)
  })
})
