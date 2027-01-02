import { type CallHandler, type ExecutionContext, HttpException } from '@nestjs/common'
import { changeHeader, givenUpHeader, mostGivenUp } from '@opengewerk/platform-domain'
import { lastValueFrom, NEVER, type Observable, of, Subject, throwError } from 'rxjs'
import { describe, expect, it } from 'vitest'

import { newId } from '../database/identifier.js'
import { identityProperty, userProperty } from './identity.js'
import { LostChangeInterceptor, LostChanges } from './lost-changes.js'

/**
 * The changes a page has given up, on their own and with a clock of the
 * test's. What they are for, a late change that writes nothing any more, is
 * tested at a route of the application.
 */

const minute = 60 * 1000

function changesAt(patienceMs = 20) {
  const clock = { now: 0 }

  return { clock, changes: new LostChanges(patienceMs, () => clock.now) }
}

function status(run: () => unknown): number {
  try {
    run()

    return 200
  } catch (error) {
    return error instanceof HttpException ? error.getStatus() : 500
  }
}

const refusalOf = (waited: Promise<unknown>) =>
  waited.then(
    () => 200,
    (error: unknown) => (error instanceof HttpException ? error.getStatus() : 500),
  )

describe('the changes a page has given up', () => {
  it('are refused when they arrive late, for an hour', () => {
    const { changes, clock } = changesAt()
    const late = newId<'change'>()

    void changes.giveUp('mia', [late])

    clock.now += 59 * minute
    expect(status(() => changes.begin('mia', late, '/customers/1'))).toBe(409)
    expect(status(() => changes.begin('mia', newId<'change'>(), '/customers/1'))).toBe(200)
    expect(status(() => changes.begin('nina', late, '/customers/1'))).toBe(200)

    clock.now += 2 * minute
    expect(status(() => changes.begin('mia', late, '/customers/1'))).toBe(200)
  })

  it('are kept up to a number per account, the latest ones', () => {
    const { changes } = changesAt()
    const late = Array.from({ length: 202 }, () => newId<'change'>())

    for (const change of late) {
      void changes.giveUp('mia', [change])
    }

    expect(status(() => changes.begin('mia', late[1]!, '/customers/1'))).toBe(200)
    expect(status(() => changes.begin('mia', late[2]!, '/customers/1'))).toBe(409)
    expect(status(() => changes.begin('mia', late[201]!, '/customers/1'))).toBe(409)
  })

  it('hold up a change to their own address while they run, and nothing else for long', async () => {
    const { changes } = changesAt()
    const slow = newId<'change'>()
    const end = changes.begin('mia', slow, '/customers/1')

    // Another account knows nothing of it.
    expect(await changes.giveUp('nina', [slow], '/customers/1')).toEqual([slow])

    // Still running after the wait: named again by the page, so not settled.
    expect(await changes.giveUp('mia', [slow])).toEqual([])
    expect(await changes.giveUp('mia', [slow], '/sites/1')).toEqual([])
    expect(await refusalOf(changes.giveUp('mia', [slow], '/customers/1'))).toBe(503)

    end()
    expect(await changes.giveUp('mia', [slow], '/customers/1')).toEqual([slow])
  })

  it('run until the last request that carries them has ended', async () => {
    const { changes } = changesAt()
    const twice = newId<'change'>()
    const [first, second] = [1, 2].map(() => changes.begin('mia', twice, '/customers/1'))

    first?.()
    expect(await refusalOf(changes.giveUp('mia', [twice], '/customers/1'))).toBe(503)
    second?.()
    expect(await changes.giveUp('mia', [twice], '/customers/1')).toEqual([twice])
  })

  it('are not taken a second time, neither while they run nor after they have ended', async () => {
    const { changes } = changesAt()
    const slow = newId<'change'>()
    const end = changes.begin('mia', slow, '/customers/1')

    await changes.giveUp('mia', [slow])
    expect(status(() => changes.begin('mia', slow, '/customers/1'))).toBe(409)
    end()
    expect(status(() => changes.begin('mia', slow, '/customers/1'))).toBe(409)
  })

  it('are waited for once and not by every request anew', async () => {
    const { changes, clock } = changesAt(10 * minute)
    const slow = newId<'change'>()

    changes.begin('mia', slow, '/imports')

    const first = changes.giveUp('mia', [slow])

    clock.now += 10 * minute
    // Counted from the first time, so this one does not wait another ten minutes.
    expect(await changes.giveUp('mia', [slow])).toEqual([])
    void first
  })

  it('are waited for each for its own time, whatever else has run for long', async () => {
    const { changes, clock } = changesAt(200)
    const [old, recent] = [newId<'change'>(), newId<'change'>()]

    changes.begin('mia', old, '/imports')
    await changes.giveUp('mia', [old])
    clock.now += 30_000

    const end = changes.begin('mia', recent, '/customers/1')

    setTimeout(end, 50)
    expect(await changes.giveUp('mia', [old, recent])).toEqual([recent])
  })

  it('hold up nothing once they have ended while another was waited for', async () => {
    const { changes, clock } = changesAt(200)
    const [old, recent] = [newId<'change'>(), newId<'change'>()]
    const endOld = changes.begin('mia', old, '/customers/1')

    await changes.giveUp('mia', [old])
    clock.now += 30_000

    const endRecent = changes.begin('mia', recent, '/sites/1')

    setTimeout(endOld, 20)
    setTimeout(endRecent, 60)
    expect(await changes.giveUp('mia', [old, recent], '/customers/1')).toEqual([old, recent])
  })

  it('are not waited for where every request that carries them could be stopped', async () => {
    const { changes } = changesAt()
    // So patient that this test would be given up long before it is.
    const { changes: patient } = changesAt(10 * minute)
    const [stopped, half] = [newId<'change'>(), newId<'change'>()]

    patient.begin('mia', stopped, '/sync', () => true)
    expect(await patient.giveUp('mia', [stopped], '/sync')).toEqual([stopped])

    changes.begin('mia', half, '/sync', () => true)
    changes.begin('mia', half, '/sync', () => false)
    expect(await refusalOf(changes.giveUp('mia', [half], '/sync'))).toBe(503)
  })
})

/** One request through the interceptor: its status, and what the answer says is settled. */
async function through(
  interceptor: LostChangeInterceptor,
  over: {
    method?: string
    change?: string
    givenUp?: string
    userId?: string
    signedIn?: string
    answer?: Observable<unknown>
  },
) {
  const said: Record<string, string> = {}
  const headers: Record<string, string | undefined> = {
    [changeHeader]: over.change,
    [givenUpHeader]: over.givenUp,
  }
  const asked = {
    method: over.method ?? 'PATCH',
    path: '/customers/1',
    header: (name: string) => headers[name],
    ...(over.userId ? { [identityProperty]: { userId: over.userId } } : {}),
    ...(over.signedIn ? { [userProperty]: { userId: over.signedIn, sessionId: 's' } } : {}),
  }
  const context = {
    switchToHttp: () => ({
      getRequest: () => asked,
      getResponse: () => ({ setHeader: (name: string, value: string) => (said[name] = value) }),
    }),
  } as unknown as ExecutionContext
  const next: CallHandler = { handle: () => over.answer ?? of(null) }
  const code = await interceptor
    .intercept(context, next)
    .then((answer) => lastValueFrom(answer))
    .then(
      () => 200,
      (error: unknown) => (error instanceof HttpException ? error.getStatus() : 500),
    )

  return { code, settled: said[givenUpHeader] }
}

describe('the interceptor of lost changes', () => {
  const made = () => new LostChangeInterceptor(changesAt().changes)

  it('refuses a late change, also of somebody who is only signed in', async () => {
    const interceptor = made()
    const late = newId<'change'>()

    expect(await through(interceptor, { method: 'GET', signedIn: 'mia', givenUp: late })).toEqual({
      code: 200,
      settled: late,
    })
    expect((await through(interceptor, { signedIn: 'mia', change: late })).code).toBe(409)
    expect((await through(interceptor, { userId: 'mia', change: late })).code).toBe(409)
  })

  it('says of a change it held off that it never began, and never lets it', async () => {
    const interceptor = made()
    const [slow, next] = [newId<'change'>(), newId<'change'>()]
    const answer = new Subject<unknown>()
    const ended = through(interceptor, { userId: 'mia', change: slow, answer })

    expect(await through(interceptor, { userId: 'mia', change: next, givenUp: slow })).toEqual({
      code: 503,
      settled: next,
    })

    // Sent a second time, by a browser or a proxy, once nothing is in its way any more.
    answer.next(null)
    answer.complete()
    expect((await ended).code).toBe(200)
    expect((await through(interceptor, { userId: 'mia', change: next })).code).toBe(409)
  })

  it('has nothing settled to say where a request without a name is held off', async () => {
    const interceptor = made()
    const slow = newId<'change'>()

    void through(interceptor, { userId: 'mia', change: slow, answer: NEVER })
    expect(await through(interceptor, { userId: 'mia', givenUp: slow })).toEqual({
      code: 503,
      settled: '',
    })
  })

  it('ends a change that failed, so that the next one does not wait for it', async () => {
    const interceptor = made()
    const change = newId<'change'>()
    const failed = throwError(() => new Error('no'))

    expect((await through(interceptor, { userId: 'mia', change, answer: failed })).code).toBe(500)
    expect(await through(interceptor, { userId: 'mia', givenUp: change })).toEqual({
      code: 200,
      settled: change,
    })
  })

  it('takes only names of changes, and no more than a page names', async () => {
    const interceptor = made()
    const many = Array.from({ length: mostGivenUp + 1 }, () => newId<'change'>())

    const noted = await through(interceptor, {
      userId: 'mia',
      givenUp: ['not a name', ...many].join(', '),
    })

    // What is no name takes one of the places.
    expect(noted.settled?.split(',')).toEqual(many.slice(0, mostGivenUp - 1))

    const arrived = await Promise.all(
      many.map((change) => through(interceptor, { userId: 'mia', change })),
    )

    expect(arrived.map(({ code }) => code)).toEqual(
      many.map((_, at) => (at < mostGivenUp - 1 ? 409 : 200)),
    )
  })

  it('keeps nothing for a request without an account', async () => {
    const interceptor = made()
    const change = newId<'change'>()

    expect((await through(interceptor, { givenUp: change })).settled).toBeUndefined()
    expect((await through(interceptor, { userId: 'mia', change })).code).toBe(200)
  })
})
