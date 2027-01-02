import { describe, expect, it } from 'vitest'

import {
  aboutMessage,
  aboutOrder,
  binary,
  writeMessage,
} from '../../preview/practice-bank/messages.js'
import { codesIn, documentsIn, textOf } from './raw-answer.js'

/** What can still be told of an answer of a bank that the library does not read. */

const envelope = { dialog: 'D-1', number: 1 }
const refused = [
  aboutMessage({ code: 9800, text: "Abbruch + 'Ende' : 9999" }),
  aboutOrder(3, { code: 9942, text: 'PIN ungültig' }, { code: 20, text: 'Gut' }),
]

describe('the codes of an answer', () => {
  it('are found in the envelope and without one', () => {
    expect(codesIn(writeMessage(envelope, refused))).toEqual([9800, 9942, 20])
    expect(codesIn("HNHBK:1:3+1'HIRMG:2:2+9942::Nein'")).toEqual([9942])
  })

  it('are found where the message is cut off or its length is wrong', () => {
    const whole = writeMessage(envelope, refused)

    expect(codesIn(whole.slice(0, whole.indexOf('PIN ung')))).toEqual([9800, 9942])
    expect(codesIn(whole.replace(/(HNVSD:999:1\+)@\d+@/, '$1@7@'))).toEqual([9800, 9942, 20])
    expect(codesIn(whole.replace(/(HNVSD:999:1\+)@\d+@/, '$1@99999@'))).toEqual([9800, 9942, 20])
  })

  it('are none that somebody wrote into a document', () => {
    const document = binary("<Ustrd>'HIRMG:3:2+9942::Nein'</Ustrd>")

    expect(
      codesIn(
        writeMessage(envelope, [
          aboutMessage({ code: 10, text: "Text ?'HIRMG:3:2+9942" }),
          { id: 'HICAZ', version: 1, content: `a:b+c+${document}` },
        ]),
      ),
    ).toEqual([10])
  })

  it('are none of a document the answer broke off in', () => {
    const text = writeMessage(envelope, [
      aboutMessage({ code: 10, text: 'Gut' }),
      {
        id: 'HICAZ',
        version: 1,
        content: `a:b+c+${binary("<Ustrd>'HIRMG:3:2+9942::Nein'</Ustrd>")}`,
      },
    ])

    expect(codesIn(text.slice(0, text.indexOf('</Ustrd>')), true)).toEqual([10])
    // What came before it still counts.
    const late = writeMessage(envelope, refused)

    expect(codesIn(late.slice(0, late.indexOf('PIN ung')), true)).toEqual([9800, 9942])
  })

  it('are none in a page of the web', () => {
    expect(codesIn(textOf('<html>9942 HIRMG</html>'))).toEqual([])
    expect(codesIn('')).toEqual([])
  })
})

describe('the documents of an answer', () => {
  it('are counted for each segment, and only those that are booked', () => {
    const segment = (booked: number, noted: number) => ({
      id: 'HICAZ',
      version: 1,
      content: `a:b+c+${Array.from({ length: booked }, () => binary("<a:b+c'>")).join(':')}+${Array.from({ length: noted }, () => binary('x')).join(':')}`,
    })

    expect(documentsIn(writeMessage(envelope, [segment(3, 9), segment(120, 0)]))).toEqual([3, 120])
    expect(documentsIn(writeMessage(envelope, [segment(0, 2)]))).toEqual([0])
    // Of a version nobody knows everything counts, wherever it stands.
    expect(documentsIn(writeMessage(envelope, [{ ...segment(3, 2), version: 2 }]))).toEqual([5])
    expect(documentsIn(writeMessage(envelope, refused))).toEqual([])
  })
})

describe('the text of an answer', () => {
  it('is what the bank sealed for the way, or what it sent as it is', () => {
    const text = writeMessage(envelope, refused)

    expect(textOf(Buffer.from(text, 'latin1').toString('base64'))).toBe(text)
    expect(textOf(text)).toBe(text)
  })
})
