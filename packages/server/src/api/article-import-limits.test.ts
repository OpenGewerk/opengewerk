import { createServer } from 'node:http'

import { describe, expect, it } from 'vitest'

import { importReadLimits } from './article-imports.controller.js'

/**
 * The route promised a file ten minutes, and Node ended every request after
 * five (#1153): a large catalogue broke off as one that did not come in whole,
 * and its business waited five minutes before the next try.
 */
describe('the time a file of an import is given', () => {
  it('ends before Node ends the request, by the seconds before the route starts to read', () => {
    // Node counts from the first byte of the request; the route from where it
    // starts to read the body, after headers, guards and the check of the
    // supplier. Node checks every 30 seconds, which only ever ends it later.
    expect(importReadLimits.wholeMs + 5_000).toBeLessThanOrEqual(createServer().requestTimeout)
  })
})
