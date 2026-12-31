import { expect, it } from 'vitest'

import { authorNamed } from './defects.js'

it('says who did something, with a name or the words in its place', () => {
  expect(authorNamed('Mia Lang', 'somebody')).toBe('Mia Lang')
  expect(authorNamed('Mia Lang', 'oneself', 'von')).toBe('von Mia Lang')
  expect(authorNamed('Mia Lang', 'somebody', 'für')).toBe('für Mia Lang')

  expect(authorNamed('', 'oneself')).toBe('Du')
  expect(authorNamed('', 'oneself', 'von')).toBe('von dir')
  expect(authorNamed('', 'oneself', 'für')).toBe('für dich')

  expect(authorNamed(undefined, 'somebody')).toBe('Jemand aus dem Betrieb')
  expect(authorNamed(undefined, 'somebody', 'von')).toBe('von jemandem aus dem Betrieb')
  expect(authorNamed(undefined, 'somebody', 'für')).toBe('für jemanden aus dem Betrieb')
})

it('takes nobody for the person looking because of a name', () => {
  expect(authorNamed('Du', 'somebody', 'von')).toBe('von Du')
})
