import { describe, expect, it } from 'vitest'

import { roles } from './authorization.js'
import { inquiryTextProblem, stateAfterAnswer } from './inquiry.js'

/** A question about a document (#326), and who may ask one. */

describe('a question about a document', () => {
  it('is a text somebody can read', () => {
    expect(inquiryTextProblem('Wofür war das?')).toBeNull()
    expect(inquiryTextProblem(' \n')).toContain('fehlt')
    expect(inquiryTextProblem(undefined)).toContain('fehlt')
    expect(inquiryTextProblem('x'.repeat(5_000))).toBeNull()
    expect(inquiryTextProblem('x'.repeat(5_001))).toContain('5.000')
    // Counted as somebody reads them: a sign of two units is one.
    expect(inquiryTextProblem('😀'.repeat(5_000))).toBeNull()
    expect(inquiryTextProblem('😀'.repeat(5_001))).toContain('5.000')
  })

  it('is answered by anybody but the one who asked, who opens it again', () => {
    expect(stateAfterAnswer(false)).toBe('answered')
    expect(stateAfterAnswer(true)).toBe('open')
  })
})

describe('the tax adviser', () => {
  it('only reads the books and asks, with a second factor, and is written down', () => {
    const { permissions, secondFactor, logged, leads } = roles.tax_adviser

    expect({ secondFactor, logged, leads }).toEqual({
      secondFactor: true,
      logged: true,
      leads: false,
    })
    // These and no other: without the sync nothing of the business is put on
    // a computer that is not its own.
    expect([...permissions].sort()).toEqual([
      'incoming_invoice.read',
      'inquiry.write',
      'journal.read',
      'payment.read',
      'push.write',
    ])
    // Nobody who works here is written down, and everybody from outside is.
    expect(
      Object.values(roles)
        .filter((role) => role.logged)
        .map((role) => role.key),
    ).toEqual(['tax_adviser', 'tax_auditor'])
  })
})
