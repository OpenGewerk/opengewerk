import { request } from '@opengewerk/platform-web/sync'

/**
 * Whether files from outside are checked for viruses on this instance (#340),
 * for the card that takes them to say so when they are not.
 */
export interface ScannerState {
  readonly available: boolean
}

export const scannerKey = ['files', 'scanner'] as const

export function scannerState(): Promise<ScannerState> {
  return request<ScannerState>('/files/scanner')
}
