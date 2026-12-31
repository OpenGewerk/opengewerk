import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { CopyButton } from './copy-button.js'

/** A text that is copied, or a sentence that says it was not (#1513). */

afterEach(() => {
  cleanup()
  // Uncovers the one of the test browser again.
  Reflect.deleteProperty(navigator, 'clipboard')
})

/** Presses it in a browser with this clipboard, or none. */
const press = (clipboard: object | undefined): void => {
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: clipboard })
  render(<CopyButton text="https://nord.example.de/link">Kopieren</CopyButton>)

  screen.getByRole('button', { name: 'Kopieren' }).click()
}

describe('a button that copies', () => {
  it('hands the text on and says nothing', () => {
    const writeText = vi.fn(() => Promise.resolve())

    press({ writeText })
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

  it('says so where there is no clipboard, as without a certificate', async () => {
    press(undefined)
    expect(await screen.findByRole('alert')).toBeTruthy()
  })
})
