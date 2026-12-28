import { createContext } from 'react'

/**
 * The form around a question, where one can be held (`UntilRead`): while it is,
 * nothing goes out of it, and the question stands `beside` it, for a browser
 * would lock its way out along with the form.
 */
export interface HeldForm {
  readonly locked: boolean
  readonly beside: HTMLElement | null
}

export const HeldFormContext = createContext<HeldForm | null>(null)
