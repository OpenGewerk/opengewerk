import { createServer } from 'node:http'

import { describe, expect, it } from 'vitest'

import { importReadLimits } from './article-imports.controller.js'

/**
 * The route promised a file ten minutes, and Node ended every request after
 * five (#1153): a large catalogue broke off as one that did not come in whole,
 * and its business waited five minutes before the next try.
 */
describe('the time a file of an import is given', () => {
  it('ends before Node ends the request, which it checks every 30 seconds', () => {
    expect(importReadLimits.wholeMs + 30_000).toBeLessThanOrEqual(createServer().requestTimeout)
  })
})
