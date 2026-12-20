import type { RequestedFile } from '@opengewerk/platform-web/sync'

/** Hands the file to the browser to save, under the name the server gave it. */
export function saveFile(file: RequestedFile, fallback: string): void {
  const address = URL.createObjectURL(file.content)
  const link = document.createElement('a')

  link.href = address
  link.download = file.name ?? fallback
  link.click()
  // The browser has taken the file once the click is through.
  setTimeout(() => {
    URL.revokeObjectURL(address)
  }, 0)
}
