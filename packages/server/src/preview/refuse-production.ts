/**
 * What keeps the preview out of production, without a single import: the
 * practice bank starts in a container that has nothing but Node.
 */

/**
 * A start of the preview that was refused, with the sentence why. Its own
 * class so that the entry point prints the sentence and not a stack trace
 * above it.
 */
export class PreviewRefused extends Error {}

/** The preview lets everything through, so it does not start where that would matter. */
export function refuseProduction(environment: NodeJS.ProcessEnv = process.env): void {
  if (environment['NODE_ENV'] === 'production') {
    throw new PreviewRefused(
      'Die Vorschau lässt jede Anfrage ohne Anmeldung durch und startet deshalb nicht mit ' +
        'NODE_ENV=production.',
    )
  }
}
