import { createServer, type Server, type Socket } from 'node:net'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import {
  clamdScanner,
  fileScannerFrom,
  noFileScanner,
  scanAnswer,
  scannerAddressOf,
  type ScannerAddress,
} from './scanner.js'

/**
 * The EICAR test file, which every virus scanner reports and which does
 * nothing. Put together here so that this file is no test file itself.
 */
const eicar = new TextEncoder().encode(
  ['X5O!P%@AP[4\\PZX54(P^)7CC)7}$', 'EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*'].join(''),
)

/** A clamd as far as INSTREAM and PING go, which finds EICAR and nothing else. */
function fakeClamd(): Promise<{ server: Server; address: ScannerAddress; streams: Buffer[] }> {
  const streams: Buffer[] = []

  return new Promise((resolve) => {
    const server = createServer((socket) => {
      let received = Buffer.alloc(0)

      socket.on('data', (chunk: Buffer) => {
        received = Buffer.concat([received, chunk])

        if (received.toString('ascii').startsWith('zPING\0')) {
          socket.end('PONG\0')

          return
        }

        // Anything but INSTREAM is an answer no client wants.
        if (received.byteLength < 10) {
          return
        }

        if (received.subarray(0, 10).toString('ascii') !== 'zINSTREAM\0') {
          socket.end('UNKNOWN COMMAND\0')

          return
        }

        const command = 'zINSTREAM\0'.length
        let at = command
        const pieces: Buffer[] = []

        while (at + 4 <= received.byteLength) {
          const length = received.readUInt32BE(at)

          if (length === 0) {
            const stream = Buffer.concat(pieces)
            streams.push(stream)
            socket.end(
              stream.toString('latin1').includes('EICAR-STANDARD-ANTIVIRUS-TEST-FILE')
                ? 'stream: Eicar-Signature FOUND\0'
                : 'stream: OK\0',
            )

            return
          }

          if (at + 4 + length > received.byteLength) {
            return
          }

          pieces.push(received.subarray(at + 4, at + 4 + length))
          at += 4 + length
        }
      })
    })

    server.listen(0, '127.0.0.1', () => {
      const bound = server.address()
      const port = typeof bound === 'object' && bound ? bound.port : 0

      resolve({ server, address: { host: '127.0.0.1', port }, streams })
    })
  })
}

let fake: Awaited<ReturnType<typeof fakeClamd>>

beforeAll(async () => {
  fake = await fakeClamd()
})

afterAll(() => {
  fake.server.close()
})

describe('the virus scan of a file (#340)', () => {
  it('finds the EICAR test file and names its signature', async () => {
    expect(await clamdScanner(fake.address).scan(eicar)).toEqual({
      state: 'infected',
      signature: 'Eicar-Signature',
    })
  })

  it('passes a clean file, sent whole in pieces of its length', async () => {
    const large = new Uint8Array(200_000).map((_, index) => index % 251)

    expect(await clamdScanner(fake.address).scan(large)).toEqual({ state: 'clean' })
    expect(fake.streams.at(-1)?.equals(Buffer.from(large))).toBe(true)
  })

  it('fails a file where a scanner switched on does not listen, as while it starts', async () => {
    const closed = await fakeClamd()
    closed.server.close()

    expect(await clamdScanner(closed.address, 2_000).scan(eicar)).toEqual({
      state: 'failed',
      reason: 'Der Virenscanner ist gerade nicht zu erreichen.',
      reached: false,
    })
    expect(await clamdScanner({ host: 'scanner.invalid', port: 3310 }).scan(eicar)).toMatchObject({
      state: 'failed',
    })
    expect(await clamdScanner(closed.address).available()).toBe(false)
    expect(await clamdScanner(fake.address).available()).toBe(true)
  })

  it('takes an error of clamd for a file it could not check, and not for a clean one', () => {
    expect(scanAnswer("stream: Can't write to file ERROR")).toEqual({
      state: 'failed',
      reason: 'Der Virenscanner meldete einen Fehler bei der Prüfung.',
      reached: true,
    })
    expect(scanAnswer('INSTREAM size limit exceeded. ERROR')).toEqual({
      state: 'unscannable',
      reason: 'Die Datei ist zu groß, um sie ganz zu prüfen.',
    })
    expect(scanAnswer('stream: OK')).toEqual({ state: 'clean' })
    expect(scanAnswer('stream: Heuristics.Encrypted.Zip FOUND')).toEqual({
      state: 'unscannable',
      reason: 'Die Datei ist ein verschlüsseltes Archiv, dessen Inhalt sich nicht prüfen lässt.',
    })
    expect(scanAnswer('stream: Heuristics.Limits.Exceeded.MaxScanTime FOUND')).toEqual({
      state: 'unscannable',
      reason: 'Die Prüfung der Datei dauerte länger, als sie dauern darf.',
    })
    expect(scanAnswer('stream: Heuristics.Limits.Exceeded.MaxFileSize FOUND')).toEqual({
      state: 'unscannable',
      reason: 'Die Datei ist zu groß oder zu tief verschachtelt, um sie ganz zu prüfen.',
    })
  })

  it('fails a file a scanner takes and does not answer for in time, and knows when it is done', async () => {
    const taken: Socket[] = []
    const silent = createServer((socket) => {
      taken.push(socket)
    })

    await new Promise<void>((resolve) => silent.listen(0, '127.0.0.1', resolve))

    try {
      const bound = silent.address()
      const port = typeof bound === 'object' && bound ? bound.port : 0
      const result = await clamdScanner({ host: '127.0.0.1', port }, 300).scan(eicar)

      expect(result).toMatchObject({
        state: 'failed',
        reason: 'Der Virenscanner hat nicht rechtzeitig geantwortet.',
        reached: true,
      })

      // The connection stays open while clamd is at the file; it is done once
      // clamd closes it.
      const busy = result.state === 'failed' ? result.stillBusy : undefined
      let done = false

      expect(busy).toBeDefined()
      void busy?.then(() => {
        done = true
      })
      await new Promise((resolve) => setTimeout(resolve, 100))
      expect(done).toBe(false)

      for (const socket of taken) {
        socket.end()
      }

      await busy
      expect(done).toBe(true)
    } finally {
      for (const socket of taken) {
        socket.destroy()
      }

      silent.close()
    }
  })

  it('breaks off on an answer longer than any of clamd, also with its zero byte in it', async () => {
    const chatty = createServer((socket) => {
      socket.once('data', () => {
        // Without the limit this would pass as clean once trimmed.
        socket.write(`${' '.repeat(10_000)}stream: OK\0`)
      })
    })

    await new Promise<void>((resolve) => chatty.listen(0, '127.0.0.1', resolve))

    try {
      const bound = chatty.address()
      const port = typeof bound === 'object' && bound ? bound.port : 0

      expect(await clamdScanner({ host: '127.0.0.1', port }, 2_000).scan(eicar)).toMatchObject({
        state: 'failed',
        reached: true,
      })
    } finally {
      chatty.close()
    }
  })

  it('breaks off on an answer longer than any of clamd', async () => {
    const chatty = createServer((socket) => {
      socket.once('data', () => {
        socket.write('x'.repeat(10_000))
      })
    })

    await new Promise<void>((resolve) => chatty.listen(0, '127.0.0.1', resolve))

    try {
      const bound = chatty.address()
      const port = typeof bound === 'object' && bound ? bound.port : 0

      expect(await clamdScanner({ host: '127.0.0.1', port }, 2_000).scan(eicar)).toEqual({
        state: 'failed',
        reason: 'Der Virenscanner brach die Prüfung ab.',
        reached: true,
      })
    } finally {
      chatty.close()
    }
  })

  it('takes no answer as clean that closes before its zero byte', async () => {
    const cut = createServer((socket) => {
      socket.once('data', (chunk: Buffer) => {
        socket.end(chunk.toString('ascii').startsWith('zPING') ? 'PONG' : 'stream: OK')
      })
    })

    await new Promise<void>((resolve) => cut.listen(0, '127.0.0.1', resolve))

    try {
      const bound = cut.address()
      const port = typeof bound === 'object' && bound ? bound.port : 0

      expect(await clamdScanner({ host: '127.0.0.1', port }, 2_000).scan(eicar)).toEqual({
        state: 'failed',
        reason: 'Der Virenscanner brach die Prüfung ab.',
        reached: true,
      })
      expect(await clamdScanner({ host: '127.0.0.1', port }, 2_000).available()).toBe(false)
    } finally {
      cut.close()
    }
  })

  it('fails a file a scanner takes and breaks off on, and says it reached it', async () => {
    const breaking = createServer((socket) => {
      socket.once('data', () => {
        socket.resetAndDestroy()
      })
    })

    await new Promise<void>((resolve) => breaking.listen(0, '127.0.0.1', resolve))

    try {
      const bound = breaking.address()
      const port = typeof bound === 'object' && bound ? bound.port : 0

      expect(await clamdScanner({ host: '127.0.0.1', port }, 2_000).scan(eicar)).toEqual({
        state: 'failed',
        reason: 'Der Virenscanner brach die Prüfung ab.',
        reached: true,
      })
    } finally {
      breaking.close()
    }
  })

  it('has none without SCANNER_URL or at no replicas', async () => {
    expect(fileScannerFrom({})).toBe(noFileScanner)
    expect(fileScannerFrom({ SCANNER_URL: 'tcp://scanner:3310', SCANNER_REPLICAS: '0' })).toBe(
      noFileScanner,
    )
    expect(
      fileScannerFrom({ SCANNER_URL: 'tcp://scanner:3310', SCANNER_REPLICAS: '1' }).switchedOn,
    ).toBe(true)
    expect(fileScannerFrom({ SCANNER_URL: 'tcp://scanner:3310' }).switchedOn).toBe(true)
    expect(await noFileScanner.scan(eicar)).toMatchObject({ state: 'unchecked' })
  })

  it('reads SCANNER_REPLICAS as the number Compose reads in it (#1284)', () => {
    const at = (replicas: string) =>
      fileScannerFrom({ SCANNER_URL: 'tcp://scanner:3310', SCANNER_REPLICAS: replicas }).switchedOn

    // Zero however it is written, as Compose starts no scanner for it.
    expect(at('00')).toBe(false)
    expect(at(' 0 ')).toBe(false)
    // Nothing is no number: Compose starts the one it defaults to.
    expect(at('')).toBe(true)
    expect(at('  ')).toBe(true)
    expect(at('2')).toBe(true)
    expect(at('10')).toBe(true)
  })

  it('reads an address of the form tcp://host:port', () => {
    expect(scannerAddressOf('tcp://scanner:3310')).toEqual({ host: 'scanner', port: 3310 })
    expect(() => scannerAddressOf('http://scanner:3310')).toThrow('SCANNER_URL')
  })
})

/**
 * The same against a real clamd, by hand: start the image of compose.yaml with
 * port 3310 open and name it in SCANNER_TEST_URL. The CI asks the scanner of
 * the default stack instead, from inside the application (ci.yml).
 */
describe.runIf(process.env['SCANNER_TEST_URL'])('a real clamd', () => {
  it('finds the EICAR test file and passes a clean one', async () => {
    const address = scannerAddressOf(process.env['SCANNER_TEST_URL'])

    if (!address) {
      throw new Error('SCANNER_TEST_URL is empty')
    }

    const scanner = clamdScanner(address)

    expect(await scanner.available()).toBe(true)
    expect(await scanner.scan(eicar)).toMatchObject({ state: 'infected' })
    expect(await scanner.scan(new TextEncoder().encode('Ein Lageplan.'))).toEqual({
      state: 'clean',
    })
  })
})
