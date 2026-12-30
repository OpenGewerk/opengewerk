import type { RequestedFile } from '@opengewerk/platform-web/sync'

import { saveFile } from './save-file.js'

/**
 * Opens a tab that says a PDF is being made, for `showInTab` to put it there.
 * To be called by the press itself: a tab opened only after the server
 * answered is one a browser blocks. Null where it blocked this one as well.
 *
 * Null too in a browser that saves every PDF instead of showing it: the tab
 * would never leave this page, and the file be named after the address of the
 * blob. Only where it says so; an older one that does not know gets the tab.
 *
 * The page in it is under the policy of ours (`shellPolicy`), which takes no
 * style sheet written here. So everything is set on the elements themselves.
 */
export function openWaitingTab(): Window | null {
  if (!((navigator as Partial<Navigator>).pdfViewerEnabled ?? true)) {
    return null
  }

  const tab = window.open('', '_blank')

  if (tab === null) {
    return null
  }

  const page = tab.document
  const words = page.createElement('p')
  const ring = page.createElement('div')
  const viewport = page.createElement('meta')

  page.title = 'PDF wird erstellt …'
  page.documentElement.lang = 'de'
  // Light or dark as this page is, with the colours the browser has for it.
  page.documentElement.style.colorScheme = getComputedStyle(document.documentElement).colorScheme
  // Without it a phone lays the page out as wide as a desk and shrinks the words.
  viewport.name = 'viewport'
  viewport.content = 'width=device-width, initial-scale=1'
  page.head.append(viewport)
  words.setAttribute('role', 'status')
  words.textContent = page.title
  ring.setAttribute('aria-hidden', 'true')
  Object.assign(ring.style, {
    width: '32px',
    height: '32px',
    boxSizing: 'border-box',
    border: '3px solid GrayText',
    borderTopColor: 'transparent',
    borderRadius: '50%',
  })
  Object.assign(page.body.style, {
    minHeight: '100vh',
    margin: '0',
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    justifyContent: 'center',
    gap: '8px',
    font: '18px system-ui, sans-serif',
  })
  page.body.append(ring, words)

  if (!window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    ring.animate([{ rotate: '0deg' }, { rotate: '360deg' }], {
      duration: 1_000,
      iterations: Infinity,
    })
  }

  return tab
}

/**
 * Asks for a PDF and shows it in the tab that waits for it. Without a tab it is
 * saved under its name, or under `fallback`. Where it does not come, the tab
 * closes and the reason goes to whoever asked, to be said where the button is.
 * Somebody who closed the tab meanwhile does not want it any more.
 */
export async function showInTab(
  tab: Window | null,
  ask: () => Promise<RequestedFile>,
  fallback: string,
): Promise<void> {
  try {
    const file = await ask()

    if (tab === null) {
      saveFile(file, fallback)
    } else if (!tab.closed) {
      const address = URL.createObjectURL(file.content)

      tab.location.href = address
      window.setTimeout(() => {
        URL.revokeObjectURL(address)
      }, 60_000)
    }
  } catch (error) {
    tab?.close()
    throw error
  }
}
