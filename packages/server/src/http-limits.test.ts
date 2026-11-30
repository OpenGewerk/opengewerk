import { createServer } from 'node:http'

import { describe, expect, it } from 'vitest'

import { importReadLimits } from './api/article-imports.controller.js'
import { allowLongestBody } from './http-limits.js'

/**
 * Node ended every request after five minutes, before the ten minutes the
 * route of an import gives a file (#1153).
 */
describe('the time a request may take', () => {
  it('lasts the whole time the file of an import is given, with room for the answer', () => {
    const server = createServer()

    allowLongestBody(server)

    expect(server.requestTimeout).toBeGreaterThan(importReadLimits.wholeMs)
    // The headers still have to come within the minute Node gives them.
    expect(server.headersTimeout).toBe(60_000)
  })
})
