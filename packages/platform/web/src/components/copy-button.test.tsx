import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { CopyButton } from './copy-button.js'

/** A text that is copied, or a sentence that says it was not (#1513). */

afterEach(() => {
  cleanup()
  // Uncovers the one of the test browser again.
  Reflect.deleteProperty(navigator, 'clipboard')
})

/** Presses it in a browser with this clipboard, or none. */
const press = (clipboard: object | undefined) => {
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: clipboard })

  const shown = render(<CopyButton text="https://nord.example.de/link">Kopieren</CopyButton>)

  screen.getByRole('button', { name: 'Kopieren' }).click()

  return shown
}

describe('a button that copies', () => {
  it('hands the text on and says nothing', async () => {
    const writeText = vi.fn(() => Promise.resolve())

    press({ writeText })
    await act(() => Promise.resolve())
    expect(writeText).toHaveBeenCalledWith('https://nord.example.de/link')
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('says so where the browser refuses, until it went well', async () => {
    const writeText = vi
      .fn(() => Promise.resolve())
      .mockRejectedValueOnce(new DOMException('no', 'NotAllowedError'))

    press({ writeText })
    expect((await screen.findByRole('alert')).textContent).toContain('von Hand kopieren')
    screen.getByRole('button', { name: 'Kopieren' }).click()
    await waitFor(() => {
      expect(screen.queryByRole('alert')).toBeNull()
    })
  })

  it.each([
    ['goes well', true],
    ['is refused', false],
  ])('keeps saying so of a text while the one before it %s late', async (_, well) => {
    let late: () => void = () => undefined
    const writeText = vi
      .fn(() => Promise.reject(new DOMException('no', 'NotAllowedError')))
      .mockReturnValueOnce(
        new Promise<never>((resolve, reject) => {
          late = well
            ? (resolve as () => void)
            : () => {
                reject(new DOMException('no', 'NotAllowedError'))
              }
        }),
      )
    const { rerender } = press({ writeText })

    rerender(<CopyButton text="https://nord.example.de/other">Kopieren</CopyButton>)
    screen.getByRole('button', { name: 'Kopieren' }).click()
    await screen.findByRole('alert')
    await act(async () => {
      late()
      await Promise.resolve()
    })
    expect(screen.getByRole('alert')).toBeTruthy()
  })

  it('says so where there is no clipboard, as without a certificate, and says it again', async () => {
    press(undefined)

    const first = await screen.findByRole('alert')

    screen.getByRole('button', { name: 'Kopieren' }).click()
    await waitFor(() => {
      expect(first.isConnected).toBe(false)
    })
    expect(screen.getByRole('alert')).toBeTruthy()
  })
})
