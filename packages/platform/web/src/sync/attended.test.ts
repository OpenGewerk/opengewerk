import { unattendedHeader } from '@opengewerk/platform-domain'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { attendedFor, watchAttendance } from './attended.js'
import { workingInHeaders } from './transport.js'

/** What an open page asks by itself does not keep a session alive (opengewerk#1460). */
describe('a page nobody is at', () => {
  let stop: () => void

  beforeEach(() => {
    vi.useFakeTimers()
    stop = watchAttendance()
  })

  afterEach(() => {
    stop()
    vi.useRealTimers()
  })

  const says = () => workingInHeaders()[unattendedHeader]

  it('says so with every request, once nobody touched it for a while', () => {
    expect(says()).toBeUndefined()

    vi.advanceTimersByTime(attendedFor - 1)
    expect(says()).toBeUndefined()

    vi.advanceTimersByTime(1)
    expect(says()).toBe('1')
  })

  it.each(['pointerdown', 'keydown', 'click', 'wheel', 'touchstart'])(
    'is attended again after a %s, also where a screen keeps the event to itself',
    (name) => {
      const inner = document.createElement('button')

      document.body.append(inner)
      inner.addEventListener(name, (event) => {
        event.stopPropagation()
      })
      vi.advanceTimersByTime(attendedFor)
      inner.dispatchEvent(new Event(name, { bubbles: true }))

      expect(says()).toBeUndefined()
      inner.remove()
    },
  )

  it('is not attended because the pointer moved', () => {
    vi.advanceTimersByTime(attendedFor)
    document.body.dispatchEvent(new Event('pointermove', { bubbles: true }))

    expect(says()).toBe('1')
  })
})
