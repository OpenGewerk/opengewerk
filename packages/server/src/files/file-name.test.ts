import { describe, expect, it } from 'vitest'

import { endingIn, paperName } from './file-name.js'

const pdf = new TextEncoder().encode('%PDF-1.7')
const program = new Uint8Array([0x4d, 0x5a, 0x90, 0x00])

describe('the name of a file from outside', () => {
  it('ends in what the file is, also where it is cut', () => {
    expect(endingIn('Rechnung.PDF', ['pdf'])).toBe('Rechnung.PDF')
    expect(endingIn('Rechnung.pdf.exe', ['pdf'])).toBe('Rechnung.pdf.exe.pdf')
    // The last sign of the ending would fall off, and leave another one.
    expect(endingIn(`${'a'.repeat(250)}.exe.pdf`, ['pdf'])).toMatch(/^a{240}\.pdf$/)
  })

  it('goes by the bytes of a paper and not by what the invoice calls it', () => {
    expect(paperName('Lieferschein.exe', pdf)).toBe('Lieferschein.exe.pdf')
    expect(paperName('Lieferschein.exe', program)).toBe('Lieferschein.exe.bin')
    expect(paperName('Lieferschein.pdf', program)).toBe('Lieferschein.pdf.bin')
    expect(paperName('Aufmaß.xlsx', program)).toBe('Aufmaß.xlsx')
  })
})
