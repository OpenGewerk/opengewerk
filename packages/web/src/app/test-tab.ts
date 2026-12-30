import { vi } from 'vitest'

/** A tab as `window.open` hands it over: empty, and it remembers where it was sent. */
export function aTab() {
  const tab = {
    document: document.implementation.createHTMLDocument(),
    location: { href: '' },
    closed: false,
    close: vi.fn(() => {
      tab.closed = true
    }),
  }

  return tab
}
