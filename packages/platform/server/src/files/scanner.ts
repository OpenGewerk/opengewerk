import { connect } from 'node:net'

/**
 * The virus scan of a file before it is stored (#340, ADR 0007): ClamAV in a
 * container of its own, asked over the INSTREAM command of clamd.
 *
 * Four answers. A clean file is stored. A file with a finding is not, and
 * the application hears of it. A file nobody could check because there is no
 * scanner, none set up or none at its address, is stored as before: the
 * scanner is optional, and an installation without it says on its screens
 * that files go unchecked instead of refusing every photo. And a file a
 * scanner that is there could not check, because it answered with an error
 * or not in time, is refused for now: otherwise a file too large or too slow
 * for it would go past it unchecked.
 */
export type ScanResult =
  | { readonly state: 'clean' }
  | { readonly state: 'infected'; readonly signature: string }
  | { readonly state: 'unchecked'; readonly reason: string }
  | { readonly state: 'failed'; readonly reason: string }
  /**
   * A file the scanner cannot check whole, an archive past its limits: not
   * stored, and not sent again either, since it never will be checked.
   */
  | { readonly state: 'unscannable'; readonly reason: string }

export interface FileScanner {
  scan(bytes: Uint8Array): Promise<ScanResult>
  /** Whether a scanner answers now, for a screen that says files go unchecked. */
  available(): Promise<boolean>
}

/** No scanner at all: every file goes unchecked. */
export const noFileScanner: FileScanner = {
  scan: () => Promise.resolve({ state: 'unchecked', reason: 'Kein Virenscanner eingerichtet.' }),
  available: () => Promise.resolve(false),
}

export interface ScannerAddress {
  readonly host: string
  readonly port: number
}

/** The address in SCANNER_URL, `tcp://host:port`, or none. */
export function scannerAddressOf(value: string | undefined): ScannerAddress | null {
  const text = value?.trim()

  if (!text) {
    return null
  }

  const match = /^tcp:\/\/([A-Za-z0-9.-]{1,253}):([0-9]{1,5})$/.exec(text)
  const port = Number(match?.[2])

  if (!match?.[1] || !Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new Error(`SCANNER_URL muss tcp://Rechner:Port lauten, nicht ${text}.`)
  }

  return { host: match[1], port }
}

/** The pieces INSTREAM takes a file in; clamd reads each by its length first. */
const chunkBytes = 64 * 1024

/**
 * One command to clamd and its whole answer, without the NUL that ends it.
 * The `z` form: the command and the answer end with NUL.
 */
function ask(
  address: ScannerAddress,
  payload: readonly Uint8Array[],
  timeoutMs: number,
): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = connect({ host: address.host, port: address.port })
    const received: Buffer[] = []
    let settled = false

    const finish = (error: Error | null, answer?: string) => {
      if (settled) {
        return
      }

      settled = true
      socket.destroy()

      if (error) {
        reject(error)
      } else {
        resolve(answer ?? '')
      }
    }

    socket.setTimeout(timeoutMs, () => {
      finish(new ScannerTimeout())
    })
    socket.on('error', (error) => {
      finish(error)
    })
    socket.on('data', (chunk: Buffer) => {
      received.push(chunk)

      const all = Buffer.concat(received)
      const end = all.indexOf(0)

      if (end >= 0) {
        finish(null, all.subarray(0, end).toString('utf8'))
      }
    })
    socket.on('end', () => {
      finish(null, Buffer.concat(received).toString('utf8').replace(/\0+$/, ''))
    })
    socket.on('connect', () => {
      for (const part of payload) {
        socket.write(part)
      }
    })
  })
}

/** A scanner that took the file and gave no answer in time. */
class ScannerTimeout extends Error {
  constructor() {
    super('Der Virenscanner hat nicht rechtzeitig geantwortet.')
  }
}

/**
 * The errors of a connection that say no scanner is there: none listens at
 * the address, or the address names no machine, as with SCANNER_REPLICAS=0.
 */
const absent = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH'])

/** The bytes of an INSTREAM command: the file in pieces, each with its length. */
function instream(bytes: Uint8Array): Uint8Array[] {
  const parts: Uint8Array[] = [Buffer.from('zINSTREAM\0', 'ascii')]

  for (let start = 0; start < bytes.byteLength; start += chunkBytes) {
    const piece = bytes.subarray(start, Math.min(start + chunkBytes, bytes.byteLength))
    const length = Buffer.alloc(4)

    length.writeUInt32BE(piece.byteLength, 0)
    parts.push(length, piece)
  }

  parts.push(Buffer.alloc(4))

  return parts
}

/**
 * What clamd said about a stream: `stream: OK`, `stream: <name> FOUND`, or
 * an error such as a stream beyond its limit, which checked nothing.
 */
export function scanAnswer(answer: string): ScanResult {
  const text = answer.trim()

  if (text === 'stream: OK') {
    return { state: 'clean' }
  }

  const found = /^stream: (.{1,200}) FOUND$/.exec(text)

  if (found?.[1]?.startsWith('Heuristics.Limits.Exceeded')) {
    return {
      state: 'unscannable',
      reason: 'Die Datei ist zu groß oder zu tief verschachtelt, um sie ganz zu prüfen.',
    }
  }

  if (found?.[1]) {
    return { state: 'infected', signature: found[1] }
  }

  return { state: 'failed', reason: `Der Virenscanner antwortete: ${text.slice(0, 200)}` }
}

/** clamd at an address, asked for every file. */
export function clamdScanner(address: ScannerAddress, timeoutMs = 60_000): FileScanner {
  return {
    async scan(bytes) {
      try {
        return scanAnswer(await ask(address, instream(bytes), timeoutMs))
      } catch (error) {
        const code = (error as { code?: unknown } | null)?.code

        if (typeof code === 'string' && absent.has(code)) {
          return { state: 'unchecked', reason: 'Der Virenscanner ist nicht zu erreichen.' }
        }

        return {
          state: 'failed',
          reason: error instanceof Error ? error.message : 'Der Virenscanner brach ab.',
        }
      }
    },
    async available() {
      try {
        return (await ask(address, [Buffer.from('zPING\0', 'ascii')], 5_000)).trim() === 'PONG'
      } catch {
        return false
      }
    },
  }
}

/** The scanner SCANNER_URL names, or none. */
export function fileScannerFrom(environment: NodeJS.ProcessEnv = process.env): FileScanner {
  const address = scannerAddressOf(environment['SCANNER_URL'])

  return address ? clamdScanner(address) : noFileScanner
}
