import { describe, expect, it } from 'vitest'

import { RequestRefused } from '@opengewerk/platform-web/sync'

import { sentenceOf } from './sentence-of.js'

describe('the sentence of a request that did not go through', () => {
  it('is the one of the server where it answered', () => {
    expect(sentenceOf(new RequestRefused(409, 'Der Monat ist schon übergeben.'))).toBe(
      'Der Monat ist schon übergeben.',
    )
  })

  it('names the connection where nothing answered', () => {
    expect(sentenceOf(new TypeError('Failed to fetch'))).toBe(
      'Das geht nur mit einer Verbindung zum Server.',
    )
  })
})
