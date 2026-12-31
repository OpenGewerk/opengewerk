import { expect, it } from 'vitest'

import { byAuthor } from './defects.js'

it('says who did something, with a name or one of the words in its place', () => {
  expect(byAuthor('Mia Lang')).toBe('von Mia Lang')
  expect(byAuthor('Du')).toBe('von dir')
  expect(byAuthor('Jemand aus dem Betrieb')).toBe('von jemandem aus dem Betrieb')
})
