import { act, renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { clearMoneyRequests, useMoneyRequest } from './money-request.js'

const page = vi.hoisted(() => ({ turn: 0 }))

vi.mock('@opengewerk/platform-web/sync', () => ({
  accountTurn: () => page.turn,
  stillTurn: (turn: number) => turn === page.turn,
}))

beforeEach(clearMoneyRequests)

interface Body {
  readonly key: string
  readonly amountCents: number
}

const form = (what: string) => renderHook(() => useMoneyRequest<Body>(what))

describe('a request for money', () => {
  it('is shown to the next form for the same thing while it is on its way or lost', () => {
    const first = form('refund a')
    const body = { key: first.result.current.key, amountCents: 2_500 }

    act(() => {
      first.result.current.sending(body)
    })
    // The form that sent it goes on with it itself.
    expect(first.result.current.earlier).toBeNull()
    first.unmount()

    const next = form('refund a')

    expect(next.result.current.earlier).toEqual(body)
    // A form for something else has nothing to do with it.
    expect(form('refund b').result.current.earlier).toBeNull()
    // Never its key: entered alike, another booking would be taken for it.
    expect(next.result.current.key).not.toBe(body.key)
  })

  it('is gone with its answer, also one that comes after its form was left', () => {
    const first = form('refund c')
    const body = { key: first.result.current.key, amountCents: 2_500 }

    act(() => {
      first.result.current.sending(body)
    })
    first.unmount()

    const next = form('refund c')

    expect(next.result.current.earlier).toEqual(body)
    act(() => {
      first.result.current.answered(body)
    })
    expect(next.result.current.earlier).toBeNull()
  })

  it('leaves the one of the next form alone when its own answer comes late', () => {
    const first = form('refund d')
    const late = { key: first.result.current.key, amountCents: 2_500 }

    act(() => {
      first.result.current.sending(late)
    })
    first.unmount()

    const second = form('refund d')
    const body = { key: second.result.current.key, amountCents: 1_000 }

    act(() => {
      second.result.current.forget()
      second.result.current.sending(body)
    })
    act(() => {
      first.result.current.answered(late)
    })
    second.unmount()

    expect(form('refund d').result.current.earlier).toEqual(body)
  })

  it('draws a new key once it is answered, and keeps it until then', () => {
    const { result } = form('refund e')
    const { key } = result.current

    act(() => {
      result.current.sending({ key, amountCents: 1 })
    })
    expect(result.current.key).toBe(key)
    act(() => {
      result.current.answered({ key, amountCents: 1 })
    })
    expect(result.current.key).not.toBe(key)
  })

  it('is nothing to the next account on the same page', () => {
    const first = form('refund f')

    act(() => {
      first.result.current.sending({ key: first.result.current.key, amountCents: 2_500 })
    })
    first.unmount()
    page.turn += 1

    expect(form('refund f').result.current.earlier).toBeNull()
  })
})
