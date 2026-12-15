import { connect } from 'node:net'

/**
 * The virus scan of a file before it is stored (#340, ADR 0007): ClamAV in a
 * container of its own, asked over the INSTREAM command of clamd.
 *
 * A clean file is stored. A file with a finding is not, and the application
 * hears of it. Without a scanner, one not set up or switched off, a file is
 * stored unchecked as before: the scanner is optional, and an installation
 * without it says on its screens that files go unchecked instead of refusing
 * every photo. And a file a scanner that is switched on could not check, be
 * it starting, gone or answering with an error or not in time, is refused for
 * now and sent again later: otherwise every file in such a moment, or one too
 * large or too slow for it, would go past it unchecked.
 */
export type ScanResult =
  | { readonly state: 'clean' }
  | { readonly state: 'infected'; readonly signature: string }
  | { readonly state: 'unchecked'; readonly reason: string }
  /**
   * `reached` says whether clamd took the file: then it counts like any
   * other, whether clamd answered with an error, broke off or took too long,
   * so that files that fill or slow it are bounded by the hour. One that never
   * reached it, a scanner starting or gone, is the server's doing and counts not.
   */
  | {
      readonly state: 'failed'
      readonly reason: string
      readonly reached: boolean
      /**
       * When clamd took the file and is still at it after the wait: settled
       * once it is done, so that its place on the scanner stays taken until then.
       */
      readonly stillBusy?: Promise<void>
    }
  /**
   * A file the scanner cannot check whole, an archive past its limits: not
   * stored, and not sent again either, since it never will be checked.
   */
  | { readonly state: 'unscannable'; readonly reason: string }

export interface FileScanner {
  /** Whether files are checked at all, for a screen that says when they are not. */
  readonly switchedOn: boolean
  /**
   * Checks the bytes, waiting at most `waitMs` for the answer when it is
   * given and shorter than the scanner's own wait.
   */
  scan(bytes: Uint8Array, waitMs?: number): Promise<ScanResult>
  /** Whether the scanner answers now, for whoever waits for it to start. */
  available(): Promise<boolean>
}

/** No scanner at all: every file goes unchecked. */
export const noFileScanner: FileScanner = {
  switchedOn: false,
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
    let connected = false
    let length = 0

    const finish = (error: Error | null, answer?: string, keepOpen = false) => {
      if (settled) {
        return
      }

      settled = true
      clearTimeout(deadline)

      if (!keepOpen) {
        socket.destroy()
      }

      if (error) {
        reject(error)
      } else {
        resolve(answer ?? '')
      }
    }

    // One time for the whole of it, sending included, from the start: a
    // scanner not connected to by then was not reached.
    const deadline = setTimeout(() => {
      if (!connected) {
        finish(new ScannerUnreached())

        return
      }

      // Taken and not answered in time: clamd goes on with the file, as no
      // client breaking off ends a scan. The connection stays open until
      // clamd answers or closes it, at most `stillBusyMs`, so that whoever
      // waits on the scan knows when it is really over.
      const ended = new Promise<void>((resolve) => {
        const cap = setTimeout(() => {
          socket.destroy()
        }, stillBusyMs)

        socket.once('close', () => {
          clearTimeout(cap)
          resolve()
        })
      })

      finish(new ScannerTimeout(ended), undefined, true)
    }, timeoutMs)

    socket.on('error', (error) => {
      finish(connected ? error : new ScannerUnreached())
    })
    socket.on('data', (chunk: Buffer) => {
      // An answer after the wait ended: the scan is over, and so is this.
      if (settled) {
        socket.destroy()

        return
      }

      received.push(chunk)
      length += chunk.byteLength

      const end = chunk.indexOf(0)

      // As long up to the zero byte as any answer can be, wherever it came.
      if ((end >= 0 ? length - chunk.byteLength + end : length) > longestAnswerBytes) {
        finish(new Error('The scanner sent more than an answer holds.'))
      } else if (end >= 0) {
        finish(
          null,
          Buffer.concat(received)
            .subarray(0, length - chunk.byteLength + end)
            .toString('utf8'),
        )
      }
    })
    // clamd ends every answer to a z command with a zero byte; one that
    // closes before it broke off, whatever it sent.
    socket.on('end', () => {
      finish(new Error('The scanner closed before the end of its answer.'))
    })
    socket.on('connect', () => {
      connected = true

      for (const part of payload) {
        socket.write(part)
      }
    })
  })
}

/** More than any answer of clamd, which names at most a signature. */
const longestAnswerBytes = 4096

/** A scanner that could not be connected to, as while it starts. */
class ScannerUnreached extends Error {
  constructor() {
    super('Der Virenscanner ist gerade nicht zu erreichen.')
  }
}

/**
 * How long clamd may still be at a file after the application stopped
 * waiting for it, before its connection is closed all the same.
 */
export const stillBusyMs = 600_000

/** A scanner that took the file and gave no answer in time; `ended` when it is done with it. */
class ScannerTimeout extends Error {
  constructor(readonly ended: Promise<void>) {
    super('Der Virenscanner hat nicht rechtzeitig geantwortet.')
  }
}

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

  // A stream past StreamMaxLength never will be checked, however often it
  // comes; docker/scanner/clamd.conf keeps it past the largest file.
  if (text === 'INSTREAM size limit exceeded. ERROR') {
    return {
      state: 'unscannable',
      reason: 'Die Datei ist zu groß, um sie ganz zu prüfen.',
    }
  }

  const found = /^stream: (.{1,200}) FOUND$/.exec(text)

  if (found?.[1]?.startsWith('Heuristics.Encrypted.')) {
    return {
      state: 'unscannable',
      reason: 'Die Datei ist ein verschlüsseltes Archiv, dessen Inhalt sich nicht prüfen lässt.',
    }
  }

  if (found?.[1]?.startsWith('Heuristics.Limits.Exceeded.MaxScanTime')) {
    return {
      state: 'unscannable',
      reason: 'Die Prüfung der Datei dauerte länger, als sie dauern darf.',
    }
  }

  if (found?.[1]?.startsWith('Heuristics.Limits.Exceeded')) {
    return {
      state: 'unscannable',
      reason: 'Die Datei ist zu groß oder zu tief verschachtelt, um sie ganz zu prüfen.',
    }
  }

  if (found?.[1]) {
    return { state: 'infected', signature: found[1] }
  }

  // What clamd said stays in its own log: it can name paths inside its
  // container, which are nothing for the sender.
  return {
    state: 'failed',
    reason: 'Der Virenscanner meldete einen Fehler bei der Prüfung.',
    reached: true,
  }
}

/**
 * How long the application waits for clamd's answer: longer than clamd may
 * scan (MaxScanTime in docker/scanner/clamd.conf, three and a half minutes),
 * so that a file too slow to check gets clamd's verdict and is refused for
 * good, instead of coming back as a scanner that did not answer; and, with
 * the wait for a place (scanSlotLimits), shorter than the proxy in front of
 * the application waits (five minutes in its templates).
 */
export const scannerWaitMs = 240_000

/** clamd at an address, asked for every file. */
export function clamdScanner(address: ScannerAddress, timeoutMs = scannerWaitMs): FileScanner {
  return {
    switchedOn: true,
    async scan(bytes, waitMs) {
      try {
        return scanAnswer(
          await ask(
            address,
            instream(bytes),
            Math.max(0, Math.min(timeoutMs, waitMs ?? timeoutMs)),
          ),
        )
      } catch (error) {
        // Not reached, as while it starts, broken off or too slow: in every
        // case it is switched on and checked nothing.
        return {
          state: 'failed',
          reached: !(error instanceof ScannerUnreached),
          ...(error instanceof ScannerTimeout ? { stillBusy: error.ended } : {}),
          reason:
            error instanceof ScannerUnreached || error instanceof ScannerTimeout
              ? error.message
              : 'Der Virenscanner brach die Prüfung ab.',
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

/**
 * Whether SCANNER_REPLICAS says no scanner runs. Read as the number Compose
 * reads in it, so that `00` is zero here as it is there (#1284); nothing, or
 * only spaces, is no number, and Compose then starts the one it defaults to.
 */
function noReplicas(replicas: string | undefined): boolean {
  const given = replicas?.trim() ?? ''

  return given !== '' && Number(given) === 0
}

/**
 * The scanner SCANNER_URL names, or none. Compose sets the address whether
 * the scanner runs or not, and hands SCANNER_REPLICAS along with it: at 0 the
 * scanner is switched off, and anything else means it is to be there.
 */
export function fileScannerFrom(environment: NodeJS.ProcessEnv = process.env): FileScanner {
  const address = scannerAddressOf(environment['SCANNER_URL'])

  if (!address || noReplicas(environment['SCANNER_REPLICAS'])) {
    return noFileScanner
  }

  return clamdScanner(address)
}
