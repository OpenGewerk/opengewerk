import { act, renderHook } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import { useRequestKey } from './request-key.js'

const drawn = (what: string) => renderHook(() => useRequestKey(what))

describe('the key of a request', () => {
  it('goes on to the next form for the same thing while no answer came', () => {
    const first = drawn('repayment a')

    first.result.current.lost()
    first.unmount()

    expect(drawn('repayment a').result.current.key).toBe(first.result.current.key)
    expect(drawn('repayment b').result.current.key).not.toBe(first.result.current.key)
  })

  it('is a new one once the request is settled, in the form and in the next', () => {
    const { result } = drawn('refund a')
    const { key } = result.current

    act(() => {
      result.current.lost()
      result.current.settled()
    })

    expect(result.current.key).not.toBe(key)
    expect(drawn('refund a').result.current.key).not.toBe(key)
  })

  it('is a new one for every form as long as every request is answered', () => {
    expect(drawn('set-off a').result.current.key).not.toBe(drawn('set-off a').result.current.key)
  })
})
