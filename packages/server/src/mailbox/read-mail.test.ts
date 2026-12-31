import type { ChildProcess } from 'node:child_process'
import { subscribe, unsubscribe } from 'node:diagnostics_channel'

import { describe, expect, it, vi } from 'vitest'

import { atOnce } from '../apart.js'
import type { FoundMail, MailboxSession } from './client.js'
import { handsOverAny } from './mailbox.js'
import { readMail } from './read-mail.js'

const mail = new TextEncoder().encode('From: gh@example.de\r\nSubject: Rechnung\r\n\r\nAnbei.\r\n')
const found: FoundMail = { uid: 11, size: 10, arrivedAt: new Date() }

describe('the address of a sender', () => {
  const addressOf = async (from: string) =>
    (await readMail(new TextEncoder().encode(`From: ${from}\r\nSubject: x\r\n\r\nx\r\n`), 'north'))
      .address

  it('is none that was cut: it would be the address of somebody else', async () => {
    expect(await addressOf(`<${'a'.repeat(190)}@gh.example>`)).toHaveLength(201)
    expect(await addressOf(`<${'a'.repeat(300)}@gh.example>`)).toBeNull()
  })

  it('is the address alone, and none where a sentence takes its place', async () => {
    expect(await addressOf('Bitte 0800 anrufen <rechnung@gh.example>')).toBe('rechnung@gh.example')
    expect(await addressOf('bitte\u2800sofort\u2800anrufen@gh.example')).toBeNull()
    expect(await addressOf('"Bitte neu anmelden auf https://boese.example"@gh.example')).toBeNull()
  })
})

describe('the mails of several businesses at once (#339)', () => {
  it('are read a few at a time, as they take memory together', async () => {
    let [alive, most] = [0, 0]
    const started = (message: unknown) => {
      const { process: child } = message as { process: ChildProcess }

      alive += 1
      most = Math.max(most, alive)
      child.once('exit', () => {
        alive -= 1
      })
    }

    subscribe('child_process', started)

    const read = await Promise.all(
      Array.from({ length: 8 }, (_, at) => readMail(mail, `business ${String(at)}`)),
    )

    unsubscribe('child_process', started)
    expect(read.map((each) => each.subject)).toEqual(Array.from({ length: 8 }, () => 'Rechnung'))
    expect([alive, most]).toEqual([0, atOnce])
  })

  it('do not wait for a server that lets one ask for its mails and gives none', async () => {
    let opened = 0
    let fail: (reason: Error) => void = () => undefined
    const end = vi.fn(() => {
      fail(new Error('The line was ended'))
    })
    const session = {
      source: () =>
        new Promise<never>((_, reject) => {
          fail = reject
        }),
      close: () => Promise.resolve(),
      end,
    } as unknown as MailboxSession

    expect(
      await handsOverAny(
        () => {
          opened += 1

          return Promise.resolve(session)
        },
        [found, found],
        50,
      ),
    ).toBe(false)
    // Its line is gone as well, and none is opened for the next mail.
    expect(end).toHaveBeenCalled()
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(opened).toBe(1)
  })

  it('ask nothing over a line that opened too late', async () => {
    const source = vi.fn(() => Promise.resolve(mail))
    const end = vi.fn()
    const session = { source, close: () => Promise.resolve(), end } as unknown as MailboxSession
    let opens: (session: MailboxSession) => void = () => undefined

    expect(
      await handsOverAny(
        () =>
          new Promise((resolve) => {
            opens = resolve
          }),
        [found],
        20,
      ),
    ).toBe(false)
    opens(session)
    await vi.waitFor(() => {
      expect(end).toHaveBeenCalled()
    })
    expect(source).not.toHaveBeenCalled()
  })

  it('go on where the server hands over another one', async () => {
    const session = {
      source: () => Promise.resolve(mail),
      // A server that does not answer to that.
      close: () => new Promise<never>(() => undefined),
      end: () => undefined,
    } as unknown as MailboxSession

    expect(await handsOverAny(() => Promise.resolve(session), [found], 200)).toBe(true)
  })
})
