import { vi } from 'vitest'

/** Holds back every answer to this call from now on, until what this returns is called. */
export function holdAnswer(method: string, path: string): () => void {
  const answers = globalThis.fetch
  let release: () => void = () => undefined
  const released = new Promise<void>((resolve) => {
    release = resolve
  })

  vi.stubGlobal('fetch', async (asked: string, init?: RequestInit) => {
    const answer = await answers(asked, init)

    if (asked === path && (init?.method ?? 'GET') === method) {
      await released
    }

    return answer
  })

  return release
}
