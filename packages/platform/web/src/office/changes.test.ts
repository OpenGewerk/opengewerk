import { renderHook } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import { RequestRefused } from '../sync/transport.js'
import { useChanges } from './changes.js'

const opened = () =>
  renderHook(() => useChanges<{ name: string; phone: string }>({ name: 'Weber', phone: '1' }))
    .result.current

describe('what goes out of a form', () => {
  it('is what is another than when it opened, and nothing where nothing is', () => {
    const changes = opened()

    expect(changes.of({ name: 'Weber', phone: '2' })).toEqual({ phone: '2' })
    expect(changes.of({ name: 'Weber', phone: '1' })).toBeNull()
  })

  it.each([
    ['no answer', new TypeError('Failed to fetch')],
    ['an answer of no server', new RequestRefused(502, 'Bad gateway')],
  ])('is a field set back as well after %s', (_, error) => {
    const changes = opened()

    changes.failed(error, { phone: '2' })
    expect(changes.of({ name: 'Weber', phone: '1' })).toEqual({ phone: '1' })
    // Also once a later try was refused: that says nothing of the first one.
    changes.failed(new RequestRefused(422, 'So nicht.'), { phone: '3' })
    expect(changes.of({ name: 'Weber', phone: '1' })).toEqual({ phone: '1' })
  })

  it('is not a field the server has refused', () => {
    const changes = opened()

    changes.failed(new RequestRefused(422, 'So nicht.'), { phone: '2' })
    changes.failed(new TypeError('Failed to fetch'), null)
    expect(changes.of({ name: 'Weber', phone: '1' })).toBeNull()
  })
})
