import { RequestRefused } from '@opengewerk/platform-web/sync'

/** What a page says of a request that did not go through: the sentence of the server, or that nothing reached it. */
export function sentenceOf(error: unknown): string {
  return error instanceof RequestRefused
    ? error.message
    : 'Das geht nur mit einer Verbindung zum Server.'
}
