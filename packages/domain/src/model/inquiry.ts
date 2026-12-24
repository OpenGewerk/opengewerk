/**
 * A question about a document and its answers (#326, Feature-Gliederung 4.8
 * and 4.13): the tax adviser asks at an invoice, the business answers there.
 * The states are those of the contract with the hub of a firm, whose
 * questions will be rows of the same kind.
 */

export const inquiryStates = ['open', 'answered', 'closed'] as const

export type InquiryState = (typeof inquiryStates)[number]

export const inquiryStateLabel: Readonly<Record<InquiryState, string>> = {
  open: 'Offen',
  answered: 'Beantwortet',
  closed: 'Erledigt',
}

/** What a question is about: one of the documents of the books. */
export const inquirySubjects = ['document', 'incoming_invoice'] as const

export type InquirySubject = (typeof inquirySubjects)[number]

const longest = 5_000

/** Why a text is no question or answer, or null. */
export function inquiryTextProblem(text: unknown): string | null {
  if (typeof text !== 'string' || text.trim() === '') {
    return 'Es fehlt der Text.'
  }

  return [...text].length > longest ? 'Ein Text hat höchstens 5.000 Zeichen.' : null
}

/**
 * Where a question stands after somebody wrote to it: what the other side
 * says answers it, and what the side that asked adds opens it again.
 */
export function stateAfterAnswer(byTheSideThatAsked: boolean): InquiryState {
  return byTheSideThatAsked ? 'open' : 'answered'
}
