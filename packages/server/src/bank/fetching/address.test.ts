import { describe, expect, it } from 'vitest'

import { bankAddressProblem } from './address.js'

describe('the address of a bank', () => {
  it('is taken over HTTPS on its own port', () => {
    expect(bankAddressProblem('https://fints.bank.example/fints')).toBeNull()
    expect(bankAddressProblem('https://fints.bank.example:443/fints')).toBeNull()
  })

  // Each but the first over HTTPS, so that it is refused for its own reason.
  it.each([
    ['no address at all', 'fints', /keine Adresse/],
    ['without encryption', 'http://fints.bank.example/fints', /nur über HTTPS/],
    ['on another port', 'https://fints.bank.example:8443/fints', /Port/],
    ['on this machine', 'https://127.0.0.1/', /internen Netz/],
    ['on this machine as IPv6', 'https://[::1]/', /internen Netz/],
    ['on this machine as a number', 'https://2130706433/', /internen Netz/],
    ['in a private network', 'https://192.168.1.20/', /internen Netz/],
    ['with a login in it', 'https://user:secret@fints.bank.example/', /Zugangsdaten/],
  ])('is refused %s', (_, address, problem) => {
    expect(bankAddressProblem(address)).toMatch(problem)
  })
})
