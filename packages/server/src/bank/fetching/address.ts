import { isIP } from 'node:net'

import { isInternalAddress } from '@opengewerk/platform-server'

/**
 * Why an address is not one of a bank, or null where it is. The server sends
 * the login and the PIN there, so it takes what the banks have and nothing
 * else: HTTPS on its port, on the internet. The push service of a device is
 * asked the same (`endpointProblem` of the foundation).
 *
 * What a name stands for is not asked here, because it may stand for something
 * else a moment later. The connection does so itself, in `post.ts`, and takes
 * none that points inside of a network.
 */
export function bankAddressProblem(address: string): string | null {
  let url: URL

  try {
    url = new URL(address)
  } catch {
    return 'Die Adresse der Bank ist keine Adresse.'
  }

  if (url.protocol !== 'https:') {
    return 'Eine Bank wird nur über HTTPS erreicht.'
  }

  if (url.port !== '') {
    return 'Eine Bank antwortet auf dem Port für HTTPS, nicht auf einem anderen.'
  }

  if (url.username !== '' || url.password !== '') {
    return 'Die Adresse der Bank trägt Zugangsdaten, das tut keine.'
  }

  const host = url.hostname.replace(/^\[(.*)\]$/, '$1')

  if (isIP(host) !== 0 && isInternalAddress(host)) {
    return 'Die Adresse der Bank liegt in einem internen Netz.'
  }

  return null
}
