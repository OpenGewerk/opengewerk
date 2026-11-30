import type { Server } from 'node:http'

import { importReadLimits } from './api/article-imports.controller.js'

/** Room for the answer once a body that took its whole time is in. */
const answerMs = 60_000

/**
 * Lets a request run as long as the longest body a route takes, the file of an
 * import (#1153). Node ends every request whose body is not in after five
 * minutes (`requestTimeout`), before the ten minutes the route gives a file,
 * and a catalogue sent below about 5.4 Mbit/s broke off as one that did not
 * come in whole. The headers of a request still have to come within Node's
 * minute (`headersTimeout`); a body of another route may now take as long as
 * the file of an import, and its own limit of size keeps it small.
 */
export function allowLongestBody(server: Server): void {
  server.requestTimeout = Math.max(server.requestTimeout, importReadLimits.wholeMs + answerMs)
}
