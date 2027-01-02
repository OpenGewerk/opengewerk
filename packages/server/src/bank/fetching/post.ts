import { Agent as HttpAgent, type IncomingMessage, request as overHttp } from 'node:http'
import { Agent as HttpsAgent, request as overHttps } from 'node:https'
import { promisify } from 'node:util'
import { brotliDecompress, unzip } from 'node:zlib'

import { checkedLookup } from '@opengewerk/platform-server'

/**
 * One message to a bank and what comes back (#1461, ADR 0019). The PIN goes
 * through here, and so does the question whether it went out at all: what
 * never left this machine cannot have been refused, and does not count.
 *
 * The connection is made first, with its certificate checked, and gets the
 * message only then. `fetch` tells the two apart in no way: a timeout or a
 * reset may be either. It also takes a proxy from the environment, which
 * would be handed the PIN of a bank on this machine; an agent of its own
 * takes none.
 */

/** Nothing of the message went out. The only thing that says so: whatever else happens counts as sent. */
export class NotSent extends Error {
  constructor() {
    super('The message did not leave.')
  }
}

/** The message went out, or part of it, and no answer began. */
export class NoAnswer extends Error {
  constructor() {
    super('No answer came.')
  }
}

export interface BankReply {
  readonly status: number
  readonly body: Buffer
  /** Whether all of it came. Its beginning alone says what it is. */
  readonly whole: boolean
}

/** How long a connection may take, before the time for the answer begins. */
const connectWithinMs = 10_000

/** The largest answer that is taken: the largest file in Base64, and room for what is around it. */
export const largestReplyBytes = 40_000_000

const unpackers = new Map([
  ['gzip', promisify(unzip)],
  ['x-gzip', promisify(unzip)],
  ['deflate', promisify(unzip)],
  ['br', promisify(brotliDecompress)],
])

/** An answer nobody asked to be packed, unpacked. What cannot be is as good as broken off. */
async function unpacked(reply: BankReply, encoding = 'identity'): Promise<BankReply> {
  const name = encoding.trim().toLowerCase()

  if (name === 'identity' || name === '') {
    return reply
  }

  try {
    const unpack = unpackers.get(name)

    if (unpack !== undefined && reply.whole) {
      return { ...reply, body: await unpack(reply.body, { maxOutputLength: largestReplyBytes }) }
    }
  } catch {
    // Not what it says it is, or larger than it may be.
  }

  return { ...reply, whole: false }
}

/** Plain HTTP is for the practice bank on this machine, whoever asks. */
const isAllowed = ({ protocol, hostname }: URL): boolean =>
  protocol === 'https:' || (protocol === 'http:' && hostname === '127.0.0.1')

/**
 * Sends one message over a connection of its own and waits for the answer.
 * Past `deadline`, a moment of `performance.now()`, nothing is sent any more;
 * from the moment it is sent, `waitMs` are left for all of the answer. No
 * redirect is followed. No error leaves here with what caused it, which may
 * carry what the bank wrote.
 */
export async function post(
  address: URL,
  body: string,
  { deadline, waitMs }: { readonly deadline: number; readonly waitMs: number },
): Promise<BankReply> {
  if (!isAllowed(address)) {
    throw new NotSent()
  }

  const message = Buffer.from(body, 'latin1')
  const secure = address.protocol === 'https:'
  const agent = secure ? new HttpsAgent({ keepAlive: false }) : new HttpAgent({ keepAlive: false })

  const { reply, encoding } = await new Promise<{ reply: BankReply; encoding?: string }>(
    (resolve, reject) => {
      const chunks: Buffer[] = []
      let size = 0
      let sent = false
      let ended = false
      let answer: IncomingMessage | null = null
      let timer: ReturnType<typeof setTimeout> | undefined

      const request = (secure ? overHttps : overHttp)(address, {
        method: 'POST',
        agent,
        headers: {
          'Content-Type': 'text/plain',
          'Content-Length': String(message.byteLength),
          'Accept-Encoding': 'identity',
        },
        // Refuses a name that stands for an address inside a network, whatever it stood for before.
        lookup: checkedLookup(),
        // Said, so that `NODE_TLS_REJECT_UNAUTHORIZED` does not say otherwise.
        rejectUnauthorized: true,
        minVersion: 'TLSv1.2',
      })

      const end = (whole: boolean) => {
        if (ended) {
          return
        }

        ended = true
        clearTimeout(timer)
        request.destroy()
        agent.destroy()

        if (!sent) {
          reject(new NotSent())
        } else if (answer === null) {
          reject(new NoAnswer())
        } else {
          const encoding = answer.headers['content-encoding']

          resolve({
            reply: { status: answer.statusCode ?? 0, body: Buffer.concat(chunks), whole },
            ...(encoding === undefined ? {} : { encoding }),
          })
        }
      }
      const broken = () => {
        end(false)
      }
      const within = (ms: number) => {
        clearTimeout(timer)
        timer = setTimeout(broken, ms)
      }

      within(Math.min(connectWithinMs, waitMs))

      // The listeners stay, also behind the end: an error nobody listens for ends the server.
      request.on('error', broken)
      // Alone where the bank changes the protocol, or the connection goes before it is used. One
      // that ends with the answer says so there.
      request.on('close', () => {
        if (answer === null) {
          broken()
        }
      })
      request.once('socket', (socket) => {
        socket.on('error', broken)
        socket.once(secure ? 'secureConnect' : 'connect', () => {
          if (ended) {
            return
          }

          if (performance.now() >= deadline) {
            broken()

            return
          }

          sent = true
          within(waitMs)
          request.end(message)
        })
      })
      request.once('response', (response) => {
        answer = response
        response.on('error', broken)
        response.on('close', broken)
        response.on('data', (chunk: Buffer) => {
          size += chunk.byteLength

          if (size > largestReplyBytes) {
            broken()
          } else {
            chunks.push(chunk)
          }
        })
        response.on('end', () => {
          end(response.complete)
        })
      })
    },
  )

  return unpacked(reply, encoding)
}
