import type { RequestedFile } from '@opengewerk/platform-web/sync'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { aTab } from './test-tab.js'
import { openWaitingTab, showInTab } from './waiting-tab.js'

const file: RequestedFile = { content: new Blob(['%PDF']), name: 'Angebot.pdf' }

let turned: ReturnType<typeof vi.fn>
let lessMotion: boolean

beforeEach(() => {
  turned = vi.fn()
  lessMotion = false
  vi.stubGlobal('matchMedia', () => ({ matches: lessMotion }))
  Object.defineProperty(HTMLElement.prototype, 'animate', { configurable: true, value: turned })
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:pdf')
})

afterEach(() => {
  Reflect.deleteProperty(HTMLElement.prototype, 'animate')
  Reflect.deleteProperty(navigator, 'pdfViewerEnabled')
  document.documentElement.style.colorScheme = ''
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const opened = () => {
  const tab = aTab()
  const open = vi.fn(() => tab)

  vi.stubGlobal('open', open)

  return { tab, open, waiting: openWaitingTab() }
}

/** What the browser says about showing a PDF itself; undefined in one that does not know. */
function viewerIs(enabled: boolean | undefined): void {
  Object.defineProperty(navigator, 'pdfViewerEnabled', { configurable: true, value: enabled })
}

/** The names of the files handed to the browser to save, from now on. */
function savedNames(): string[] {
  const saved: string[] = []

  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    saved.push(this.download)
  })

  return saved
}

describe('a tab that waits for a PDF', () => {
  it('says so at once, in words, and turns a sign no reader hears', () => {
    document.documentElement.style.colorScheme = 'dark'

    const { document: page } = opened().tab

    expect(page.title).toBe('PDF wird erstellt …')
    expect(page.documentElement.lang).toBe('de')
    expect(page.documentElement.style.colorScheme).toBe('dark')
    expect(page.querySelector('[role="status"]')?.textContent).toBe('PDF wird erstellt …')
    expect(page.querySelectorAll('[aria-hidden="true"]')).toHaveLength(1)
    // The policy of the shells would drop either.
    expect(page.querySelector('style, script')).toBeNull()
    expect(turned).toHaveBeenCalledTimes(1)
  })

  it('is as wide as the phone it is on, so that the words stay readable', () => {
    const { document: page } = opened().tab

    expect(page.querySelector<HTMLMetaElement>('meta[name="viewport"]')?.content).toBe(
      'width=device-width, initial-scale=1',
    )
  })

  it('stands still for somebody who asked for less motion', () => {
    lessMotion = true
    opened()

    expect(turned).not.toHaveBeenCalled()
  })

  it('goes on to the PDF once it is there, and not before', async () => {
    const { tab, waiting } = opened()
    let answer: (file: RequestedFile) => void = () => undefined
    const shown = showInTab(waiting, () => new Promise((resolve) => (answer = resolve)), 'PDF.pdf')

    expect(tab.location.href).toBe('')
    answer(file)
    await shown
    expect(tab.location.href).toBe('blob:pdf')
    expect(tab.close).not.toHaveBeenCalled()
  })

  it('closes where there is none, and hands the reason on', async () => {
    const { tab, waiting } = opened()

    await expect(
      showInTab(waiting, () => Promise.reject(new Error('Kein Renderer.')), 'PDF.pdf'),
    ).rejects.toThrow('Kein Renderer.')
    expect(tab.close).toHaveBeenCalledTimes(1)
  })

  it('is left alone where somebody closed it meanwhile', async () => {
    const { tab, waiting } = opened()
    let answer: (file: RequestedFile) => void = () => undefined
    const shown = showInTab(waiting, () => new Promise((resolve) => (answer = resolve)), 'PDF.pdf')

    tab.close()
    answer(file)
    await shown
    expect(tab.location.href).toBe('')
    expect(URL.createObjectURL).not.toHaveBeenCalled()
  })

  it('is not needed: where the browser blocked it, the PDF is saved', async () => {
    const saved = savedNames()

    vi.stubGlobal('open', () => null)

    const waiting = openWaitingTab()

    expect(waiting).toBeNull()
    await showInTab(waiting, () => Promise.resolve(file), 'PDF.pdf')
    await showInTab(waiting, () => Promise.resolve({ ...file, name: null }), 'PDF.pdf')
    expect(saved).toEqual(['Angebot.pdf', 'PDF.pdf'])
  })

  it('is not opened where the browser saves every PDF, which then has its name', async () => {
    const saved = savedNames()

    viewerIs(false)

    const { open, waiting } = opened()

    expect(waiting).toBeNull()
    expect(open).not.toHaveBeenCalled()
    await showInTab(waiting, () => Promise.resolve(file), 'PDF.pdf')
    expect(saved).toEqual(['Angebot.pdf'])
  })

  it.each([true, undefined])(
    'is opened where the browser shows a PDF or does not say: %s',
    async (enabled) => {
      const saved = savedNames()

      viewerIs(enabled)

      const { tab, waiting } = opened()

      expect(waiting).toBe(tab)
      await showInTab(waiting, () => Promise.resolve(file), 'PDF.pdf')
      expect(tab.location.href).toBe('blob:pdf')
      expect(saved).toEqual([])
    },
  )
})
