import { afterEach, describe, expect, it } from 'vitest'

import { wayTo } from './focus.js'

afterEach(() => {
  document.body.replaceChildren()
})

const formWith = (...names: readonly string[]) => {
  const form = document.createElement('form')

  for (const name of names) {
    const button = document.createElement('button')

    button.textContent = name
    form.append(button)
  }

  return form
}
const buttonOf = (form: HTMLElement, at = 0) =>
  form.querySelectorAll('button')[at] as HTMLButtonElement

describe('the way back to a button', () => {
  it('leads to the same one of a form that was drawn anew', () => {
    const [first, second, drawn] = [
      formWith('Speichern'),
      formWith('Speichern'),
      formWith('Speichern'),
    ]

    document.body.append(first, second)

    const back = wayTo(buttonOf(second))

    second.replaceWith(drawn)
    expect(back()).toBe(buttonOf(drawn))
  })

  it('leads to its place where it said what it was doing', () => {
    const [form, drawn] = [formWith('Prüfen', 'Einen Moment'), formWith('Prüfen', 'Speichern')]

    document.body.append(form)

    const back = wayTo(buttonOf(form, 1))

    form.replaceWith(drawn)
    expect(back()).toBe(buttonOf(drawn, 1))
  })

  it('leads nowhere once the form is gone, and not into the next one', () => {
    const [first, second] = [formWith('Speichern'), formWith('Speichern')]

    document.body.append(first, second)

    const back = wayTo(buttonOf(first))

    first.remove()
    expect(back()).toBeNull()
  })
})
