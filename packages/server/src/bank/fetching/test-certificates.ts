import { generateKeyPairSync, type KeyObject, randomBytes, sign } from 'node:crypto'
import { isIPv4, isIPv6 } from 'node:net'

/**
 * Certificates for the tests of the connection to a bank (#1461), made while
 * they run: a private key in the repository would be one, however little it
 * opens. Written out as X.509 asks for it, because Node signs but makes no
 * certificates, and a program beside it is not on every machine.
 */

const tagged = (tag: number, ...parts: readonly Uint8Array[]): Buffer => {
  const content = Buffer.concat(parts)
  const { length } = content
  const said =
    length < 0x80
      ? [length]
      : length < 0x100
        ? [0x81, length]
        : [0x82, Math.floor(length / 0x100), length % 0x100]

  return Buffer.concat([Buffer.from([tag, ...said]), content])
}

const sequence = (...parts: readonly Uint8Array[]) => tagged(0x30, ...parts)
const octets = (content: Uint8Array) => tagged(0x04, content)
const bits = (content: Uint8Array) => tagged(0x03, Buffer.from([0]), content)
const number = (content: Uint8Array) => tagged(0x02, content)
const yes = Buffer.from([0x01, 0x01, 0xff])

/** The names of what is in a certificate, as the standard numbers them. */
const oid = (hex: string) => tagged(0x06, Buffer.from(hex, 'hex'))
const ecdsaWithSha256 = sequence(oid('2a8648ce3d040302'))
const commonName = oid('550403')
const basicConstraints = oid('551d13')
const alternativeNames = oid('551d11')

const named = (name: string) =>
  sequence(tagged(0x31, sequence(commonName, tagged(0x0c, Buffer.from(name)))))

const moment = (at: Date) =>
  tagged(0x17, Buffer.from(`${at.toISOString().replaceAll(/[-:T]/g, '').slice(2, 14)}Z`))

function addressed(host: string): Buffer {
  if (isIPv4(host)) {
    return tagged(0x87, Buffer.from(host.split('.').map(Number)))
  }

  return isIPv6(host)
    ? // The one the tests have, this machine.
      tagged(0x87, Buffer.concat([Buffer.alloc(15), Buffer.from([1])]))
    : tagged(0x82, Buffer.from(host))
}

const inPem = (kind: string, content: Buffer) =>
  `-----BEGIN ${kind}-----\n${content.toString('base64').replaceAll(/.{64}(?!$)/g, '$&\n')}\n-----END ${kind}-----\n`

const day = 24 * 60 * 60_000

function certificate(
  subject: string,
  issuer: string,
  publicKey: KeyObject,
  signedWith: KeyObject,
  extension: Buffer,
  until: number,
): string {
  const content = sequence(
    tagged(0xa0, number(Buffer.from([2]))),
    number(Buffer.concat([Buffer.from([1]), randomBytes(8)])),
    ecdsaWithSha256,
    named(issuer),
    sequence(moment(new Date(Date.now() - 30 * day)), moment(new Date(until))),
    named(subject),
    publicKey.export({ type: 'spki', format: 'der' }),
    tagged(0xa3, sequence(extension)),
  )

  return inPem(
    'CERTIFICATE',
    sequence(content, ecdsaWithSha256, bits(sign('sha256', content, signedWith))),
  )
}

export interface TestAuthority {
  /** Its own certificate, for whoever is to trust it. */
  readonly certificate: string
  /** What a server at a host shows, over from yesterday on where it is `expired`. */
  issue(host: string, expired?: boolean): { readonly key: string; readonly cert: string }
}

const pair = () => generateKeyPairSync('ec', { namedCurve: 'P-256' })

export function testAuthority(name: string): TestAuthority {
  const own = pair()

  return {
    certificate: certificate(
      name,
      name,
      own.publicKey,
      own.privateKey,
      sequence(basicConstraints, yes, octets(sequence(yes))),
      Date.now() + day,
    ),
    issue(host, expired = false) {
      const { publicKey, privateKey } = pair()

      return {
        key: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
        cert: certificate(
          host,
          name,
          publicKey,
          own.privateKey,
          sequence(alternativeNames, octets(sequence(addressed(host)))),
          Date.now() + (expired ? -day : day),
        ),
      }
    },
  }
}
