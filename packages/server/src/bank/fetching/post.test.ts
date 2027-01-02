import { spawn } from 'node:child_process'
import { connect, createServer as createTcpServer, type Server, type Socket } from 'node:net'
import {
  createServer as createTlsServer,
  getCACertificates,
  setDefaultCACertificates,
} from 'node:tls'
import { brotliCompressSync, deflateSync, gzipSync } from 'node:zlib'

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { largestReplyBytes, NoAnswer, NotSent, post } from './post.js'
import { testAuthority } from './test-certificates.js'

/** What of a message leaves this machine, what comes back, and that waiting for it always ends. */

/** Which addresses a name stands for in these tests, in place of the one that asks the system. */
const names = vi.hoisted(() => new Map<string, { address: string; family: number }[]>())

vi.mock('@opengewerk/platform-server', async (original) => {
  const all = await original<Record<string, unknown>>()
  const shipped = all['checkedLookup'] as (
    resolve?: (...given: unknown[]) => void,
  ) => (...given: unknown[]) => void

  return {
    ...all,
    checkedLookup: () => (name: string, options: unknown, done: (...given: unknown[]) => void) => {
      const known = names.get(name)

      if (known !== undefined) {
        done(null, known)
      } else {
        // As it is shipped, but for a name of this machine that nobody has to resolve.
        shipped((_name, _options, resolved) => {
          ;(resolved as (...given: unknown[]) => void)(null, [{ address: '127.0.0.1', family: 4 }])
        })(name, options, done)
      }
    },
  }
})

const message = 'die Nachricht mit der PIN'
const authority = testAuthority('Prüfstelle der Tests')
const stranger = testAuthority('Eine fremde Stelle')
const trusted = getCACertificates('default')
const ok = 'HTTP/1.1 200 OK\r\n'
const hello = `${ok}Content-Length: 5\r\n\r\nhallo`

const running = new Set<{ readonly server: Server; readonly sockets: Set<Socket> }>()
const faults: unknown[] = []
const fault = (error: unknown) => faults.push(error)

beforeAll(() => {
  setDefaultCACertificates([...trusted, authority.certificate])
  process.on('uncaughtException', fault)
  process.on('unhandledRejection', fault)
})

afterAll(() => {
  setDefaultCACertificates(trusted)
  process.off('uncaughtException', fault)
  process.off('unhandledRejection', fault)
})

beforeEach(() => {
  faults.length = 0
  names.clear()
})

afterEach(async () => {
  for (const { server, sockets } of running) {
    for (const socket of sockets) {
      socket.destroy()
    }

    server.close()
  }

  running.clear()
  // Whatever still comes of a connection given up does so here.
  await new Promise((resolve) => setTimeout(resolve, 20))
  expect(faults).toEqual([])
})

interface Seen {
  readonly url: URL
  /** Connections made, and how many of them brought the message. */
  connections: number
  messages: number
}

type Certificate = { readonly key: string; readonly cert: string }

/** A server that says something once a message is there, over TLS where it has a certificate. */
async function bankAt(
  said: (socket: Socket) => void,
  certificate: Certificate | null = authority.issue('127.0.0.1'),
  host = '127.0.0.1',
  connected: (socket: Socket) => void = () => undefined,
): Promise<Seen> {
  const sockets = new Set<Socket>()
  const seen = { url: new URL('http://127.0.0.1'), connections: 0, messages: 0 }
  const meet = (socket: Socket) => {
    let came = ''

    seen.connections += 1
    connected(socket)
    socket.on('data', (chunk: Buffer) => {
      const already = came.includes(message)

      came += chunk.toString('latin1')

      if (!already && came.includes(message)) {
        seen.messages += 1
        said(socket)
      }
    })
    socket.on('error', () => undefined)
  }
  const server: Server =
    certificate === null ? createTcpServer(meet) : createTlsServer(certificate, meet)

  server.on('tlsClientError', () => undefined)
  server.on('connection', (socket: Socket) => {
    sockets.add(socket)
    socket.on('error', () => undefined)
  })
  running.add({ server, sockets })
  await new Promise<void>((resolve) => {
    server.listen(0, host, resolve)
  })

  const { port } = server.address() as { port: number }

  seen.url = new URL(
    `${certificate === null ? 'http' : 'https'}://${host.includes(':') ? `[${host}]` : host}:${String(port)}/`,
  )

  return seen
}

const sending = (url: URL, waitMs = 300, leftMs = 60_000) =>
  post(url, message, { deadline: performance.now() + leftMs, waitMs })

/** How it ended, and it has to: longer than this nothing here may take. */
async function outcome(url: URL, waitMs?: number, leftMs?: number) {
  const late = new Promise<never>((_, reject) => {
    setTimeout(() => {
      reject(new Error('It hangs.'))
    }, 3_000).unref()
  })

  try {
    const { status, body, whole } = await Promise.race([sending(url, waitMs, leftMs), late])

    return { status, body: body.toString('latin1'), whole }
  } catch (error) {
    if (error instanceof NotSent) {
      return 'not sent'
    }

    if (error instanceof NoAnswer) {
      return 'no answer'
    }

    throw error
  }
}

const nobody = async (certificate: Certificate | null = null) => {
  const { url } = await bankAt(() => undefined, certificate)

  for (const { server } of running) {
    server.close()
  }

  return url
}
/** A socket over TLS or not, torn down without a word. */
const torn = (socket: Socket) => {
  socket.destroy()
}
const repeated = (socket: Socket, text: string) => {
  const timer = setInterval(() => socket.write(text), 10)

  socket.on('close', () => {
    clearInterval(timer)
  })
}

const ways = [
  ['HTTP', () => null],
  ['HTTPS', () => authority.issue('127.0.0.1')],
] as const

describe.each(ways)('a message over %s', (_, certificate) => {
  it('goes over one connection, and all of the answer comes back', async () => {
    const bank = await bankAt((socket) => socket.end(hello), certificate())

    expect(await outcome(bank.url)).toEqual({ status: 200, body: 'hallo', whole: true })
    expect(bank).toMatchObject({ connections: 1, messages: 1 })

    // Another one takes another, and never one that is left over.
    await outcome(bank.url)
    expect(bank).toMatchObject({ connections: 2, messages: 2 })
  })

  it.each<[string, (socket: Socket) => void, unknown]>([
    ['says nothing', () => undefined, 'no answer'],
    ['breaks off', torn, 'no answer'],
    ['says no HTTP', (socket) => socket.end('quatsch\r\n\r\n'), 'no answer'],
    [
      'changes the protocol',
      (socket) =>
        socket.write('HTTP/1.1 101 Switching\r\nConnection: Upgrade\r\nUpgrade: x\r\n\r\n'),
      'no answer',
    ],
    [
      'announces an answer without end',
      (socket) => {
        repeated(socket, 'HTTP/1.1 103 Early Hints\r\nLink: </x>\r\n\r\n')
      },
      'no answer',
    ],
    [
      'has a head larger than one may be',
      (socket) => socket.end(`${ok}X: ${'a'.repeat(70_000)}\r\n\r\n`),
      'no answer',
    ],
    [
      'breaks off in the answer',
      (socket) => socket.end(`${ok}Content-Length: 99\r\n\r\nhal`),
      { status: 200, body: 'hal', whole: false },
    ],
    [
      'breaks off in a piece of the answer',
      (socket) => socket.end(`${ok}Transfer-Encoding: chunked\r\n\r\n3\r\nhal\r\n`),
      { status: 200, body: 'hal', whole: false },
    ],
    [
      'stops in the answer',
      (socket) => socket.write(`${ok}Content-Length: 99\r\n\r\nhal`),
      { status: 200, body: 'hal', whole: false },
    ],
    [
      'ends the answer with the connection',
      (socket) => socket.end(`${ok}\r\nhallo`),
      { status: 200, body: 'hallo', whole: true },
    ],
    [
      'sends to another address',
      (socket) => socket.end('HTTP/1.1 307 x\r\nLocation: /y\r\nContent-Length: 0\r\n\r\n'),
      { status: 307, body: '', whole: true },
    ],
    [
      'is down',
      (socket) => socket.end('HTTP/1.1 502 x\r\nContent-Length: 0\r\n\r\n'),
      { status: 502, body: '', whole: true },
    ],
  ])('counts as sent where the bank %s', async (_what, said, expected) => {
    const bank = await bankAt(said, certificate())

    expect(await outcome(bank.url)).toEqual(expected)
    expect(bank).toMatchObject({ connections: 1, messages: 1 })
  })

  it('does not wait for its time where the bank changes the protocol and hangs up', async () => {
    const bank = await bankAt(
      (socket) => socket.end('HTTP/1.1 101 Switching\r\nConnection: Upgrade\r\nUpgrade: x\r\n\r\n'),
      certificate(),
    )
    const begun = performance.now()

    await expect(sending(bank.url, 5_000)).rejects.toBeInstanceOf(NoAnswer)
    expect(performance.now() - begun).toBeLessThan(2_000)
  })

  it('ends with its time where the answer drips without end', async () => {
    const bank = await bankAt((socket) => {
      socket.write(`${ok}Transfer-Encoding: chunked\r\n\r\n`)
      repeated(socket, '1\r\nx\r\n')
    }, certificate())

    expect(await outcome(bank.url)).toMatchObject({ status: 200, whole: false })
  })

  it('takes no more of an answer than it may have', async () => {
    let taken = 0
    const piece = Buffer.alloc(1_000_000, 'x')
    const bank = await bankAt((socket) => {
      const more = () => {
        while (!socket.destroyed && taken < 200) {
          taken += 1

          if (!socket.write(piece)) {
            socket.once('drain', more)

            return
          }
        }
      }

      socket.write(`${ok}\r\n`)
      more()
    }, certificate())
    const { body, whole } = await sending(bank.url, 20_000)

    expect(whole).toBe(false)
    expect(body.byteLength).toBeLessThanOrEqual(largestReplyBytes)
    expect(body.byteLength).toBeGreaterThan(largestReplyBytes - 2_000_000)
  }, 30_000)

  it('did not leave where nobody listens', async () => {
    expect(await outcome(await nobody(certificate()))).toBe('not sent')
  })

  it('does not leave once the time is up, also where that is while the connection is made', async () => {
    const bank = await bankAt((socket) => socket.end(hello), certificate())

    expect(await outcome(bank.url, 300, 0)).toBe('not sent')
    expect(bank.messages).toBe(0)
  })

  it('leaves nothing behind that ends the server, however late the bank breaks off', async () => {
    const late: Socket[] = []
    const bank = await bankAt((socket) => late.push(socket), certificate())

    expect(await outcome(bank.url, 50)).toBe('no answer')

    for (const socket of late) {
      socket.write(hello)
      socket.destroy()
    }

    // `afterEach` waits, and looks for an error nobody took.
    expect(late).toHaveLength(1)
  })
})

describe('the way to a bank', () => {
  it('has a certificate somebody known stands for, of that name and still good', async () => {
    names.set('bank.example', [{ address: '127.0.0.1', family: 4 }])

    const shown = {
      'of nobody known': stranger.issue('bank.example'),
      'of another name': authority.issue('andere.example'),
      'that is over': authority.issue('bank.example', true),
    }
    const answers: unknown[] = []

    // As somebody may have it set who had trouble with a certificate.
    for (const setting of [undefined, '0']) {
      vi.stubEnv('NODE_TLS_REJECT_UNAUTHORIZED', setting)

      for (const [what, certificate] of Object.entries(shown)) {
        const bank = await bankAt((socket) => socket.end(hello), certificate)

        bank.url.hostname = 'bank.example'
        answers.push([what, await outcome(bank.url), bank.messages])
      }
    }

    vi.unstubAllEnvs()

    const refused = Object.keys(shown).map((what) => [what, 'not sent', 0])

    expect(answers).toEqual([...refused, ...refused])

    const good = await bankAt((socket) => socket.end(hello), authority.issue('bank.example'))

    good.url.hostname = 'bank.example'
    expect(await outcome(good.url)).toMatchObject({ body: 'hallo' })
  })

  it('may be an address, of either kind', async () => {
    for (const host of ['127.0.0.1', '::1']) {
      const bank = await bankAt((socket) => socket.end(hello), authority.issue(host), host)

      expect([host, await outcome(bank.url)]).toEqual([
        host,
        { status: 200, body: 'hallo', whole: true },
      ])
    }
  })

  it('goes on to the next address of a name where nobody is at the first', async () => {
    const bank = await bankAt((socket) => socket.end(hello), authority.issue('bank.example'))

    names.set('bank.example', [
      { address: '127.0.0.2', family: 4 },
      { address: '127.0.0.1', family: 4 },
    ])
    bank.url.hostname = 'bank.example'
    expect(await outcome(bank.url, 2_000)).toMatchObject({ body: 'hallo' })
    expect(bank.messages).toBe(1)
  })

  it('leads to no name that stands for an address inside a network', async () => {
    const bank = await bankAt((socket) => socket.end(hello), authority.issue('innen.example'))

    bank.url.hostname = 'innen.example'
    expect(await outcome(bank.url)).toBe('not sent')
    expect(bank.connections).toBe(0)
  })

  it('is HTTPS, but for this machine', async () => {
    const bank = await bankAt((socket) => socket.end(hello), null, '::1')

    names.set('bank.example', [{ address: '::1', family: 6 }])
    expect(await outcome(bank.url)).toBe('not sent')
    bank.url.hostname = 'bank.example'
    expect(await outcome(bank.url)).toBe('not sent')
    expect(bank.connections).toBe(0)
  })

  it.each<[string, (socket: Socket) => void]>([
    ['says nothing', () => undefined],
    ['breaks off', torn],
  ])('is not taken where the bank %s before it is made', async (_, met) => {
    // Without TLS on the other side: the connection stands, and what makes it safe never comes.
    const bank = await bankAt(() => undefined, null, '127.0.0.1', met)

    bank.url.protocol = 'https:'
    expect(await outcome(bank.url, 200)).toBe('not sent')
    expect(bank).toMatchObject({ connections: 1, messages: 0 })
  })

  it('may take its time, which is not taken from the answer', async () => {
    expect(await outcome((await slowly(400)).url, 700)).toMatchObject({ body: 'hallo' })
  })

  /** A bank whose connection and whose answer each take a while. */
  async function slowly(ms: number) {
    const inner = await bankAt((socket) => {
      setTimeout(() => socket.end(hello), ms)
    })
    const outer = await bankAt(
      () => undefined,
      null,
      '127.0.0.1',
      (socket) => {
        socket.pause()
        setTimeout(() => {
          const through = connect(Number(inner.url.port), '127.0.0.1')

          through.on('error', () => undefined)
          socket.pipe(through).pipe(socket)
        }, ms)
      },
    )

    outer.url.protocol = 'https:'

    return outer
  }
})

describe('a packed answer', () => {
  const packed = (name: string, content: Buffer) =>
    bankAt((socket) => {
      socket.write(
        `${ok}Content-Encoding: ${name}\r\nContent-Length: ${String(content.byteLength)}\r\n\r\n`,
      )
      socket.end(content)
    })

  it('is unpacked, although nobody asked for one', async () => {
    for (const [name, pack] of [
      ['gzip', gzipSync],
      ['deflate', deflateSync],
      ['br', brotliCompressSync],
    ] as const) {
      const { url } = await packed(name, pack('hallo'))

      expect([name, await outcome(url)]).toEqual([
        name,
        { status: 200, body: 'hallo', whole: true },
      ])
    }
  })

  it('is broken off where it is none, or larger than it may be', async () => {
    for (const [name, content] of [
      ['gzip', Buffer.from('hallo')],
      ['zstd', Buffer.from('hallo')],
      ['gzip', gzipSync(Buffer.alloc(largestReplyBytes + 1))],
    ] as const) {
      const { url } = await packed(name, content)

      expect(await outcome(url, 5_000)).toMatchObject({ whole: false })
    }
  })
})

describe('a proxy in the environment', () => {
  /** Node reads the file as it is, which takes no more than leaving its types out. */
  const apart = `
    import { setDefaultCACertificates } from 'node:tls'
    import { post } from ${JSON.stringify(new URL('./post.ts', import.meta.url).href)}

    setDefaultCACertificates([process.env.TEST_AUTHORITY])

    const banks = process.argv.slice(1)

    for (const bank of banks) {
      const { status, body } = await post(new URL(bank), ${JSON.stringify(message)}, {
        deadline: performance.now() + 5_000,
        waitMs: 5_000,
      })

      console.log(status, body.toString())
    }

    await fetch(banks[0], { method: 'POST', body: 'x' }).catch(() => null)
  `

  it('is told nothing', async () => {
    const proxied: string[] = []
    const proxy = await bankAt(
      () => undefined,
      null,
      '127.0.0.1',
      (socket) => {
        socket.on('data', (chunk: Buffer) => proxied.push(chunk.toString('latin1')))
        socket.end('HTTP/1.1 502 x\r\nContent-Length: 0\r\n\r\n')
      },
    )
    const banks = [
      await bankAt((socket) => socket.end(hello), null),
      await bankAt((socket) => socket.end(hello)),
    ]

    // Node reads it when it starts, so it takes one of its own.
    const said = await new Promise<string>((resolve, reject) => {
      const child = spawn(
        process.execPath,
        ['--input-type=module', '--eval', apart, ...banks.map(({ url }) => url.toString())],
        {
          env: {
            ...process.env,
            NODE_USE_ENV_PROXY: '1',
            HTTP_PROXY: proxy.url.toString(),
            HTTPS_PROXY: proxy.url.toString(),
            NO_PROXY: '',
            TEST_AUTHORITY: authority.certificate,
          },
        },
      )
      let text = ''

      child.stdout.on('data', (chunk: Buffer) => (text += chunk.toString()))
      child.stderr.on('data', (chunk: Buffer) => (text += chunk.toString()))
      child.on('error', reject)
      child.on('close', () => {
        resolve(text)
      })
    })

    expect(said.trim().split('\n')).toEqual(['200 hallo', '200 hallo'])
    expect(banks.map(({ messages }) => messages)).toEqual([1, 1])
    // One came from `fetch` at the end, which shows that the proxy is there and is asked.
    expect(proxied).toHaveLength(1)
    // Older versions of Node ask it for a tunnel, newer ones hand it the request.
    expect(proxied[0]).toMatch(/^(CONNECT |POST http:\/\/)127\.0\.0\.1/)
  }, 30_000)
})
