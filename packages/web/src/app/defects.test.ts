import { expect, it } from 'vitest'

import { authorNamed } from './defects.js'

it('says who did something, with a name or the words in its place', () => {
  expect(authorNamed('Mia Lang', 'somebody')).toBe('Mia Lang')
  expect(authorNamed('Mia Lang', 'oneself', 'by')).toBe('von Mia Lang')
  expect(authorNamed('Mia Lang', 'somebody', 'for')).toBe('für Mia Lang')

  expect(authorNamed('', 'oneself')).toBe('Du')
  expect(authorNamed('', 'oneself', 'by')).toBe('von dir')
  expect(authorNamed('', 'oneself', 'for')).toBe('für dich')

  expect(authorNamed(undefined, 'somebody')).toBe('Jemand aus dem Betrieb')
  expect(authorNamed(undefined, 'somebody', 'by')).toBe('von jemandem aus dem Betrieb')
  expect(authorNamed(undefined, 'somebody', 'for')).toBe('für jemanden aus dem Betrieb')
})

it('takes nobody for the person looking because of a name', () => {
  expect(authorNamed('Du', 'somebody', 'by')).toBe('von Du')
})
