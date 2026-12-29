import { afterEach, describe, expect, it } from 'vitest'

import { isLocked, wayTo } from './focus.js'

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
    // As many as before, and still not the same form.
    document.body.append(formWith('Prüfen'))
    expect(back()).toBeNull()
    document.body.append(formWith('Speichern'))
    expect(back()).toBeNull()
  })
})

it('leads nowhere where all were drawn anew, and one less', () => {
  const [first, second] = [formWith('Speichern'), formWith('Speichern')]

  document.body.append(first, second)

  const back = wayTo(buttonOf(first))

  document.body.replaceChildren(formWith('Speichern'))
  expect(back()).toBeNull()
})

describe('a button that takes no focus', () => {
  it('is one that is locked itself or with the form around it, but for the title of that', () => {
    const [locked, around, title, open] = ['', '', '', ''].map(() =>
      document.createElement('button'),
    ) as [HTMLButtonElement, HTMLButtonElement, HTMLButtonElement, HTMLButtonElement]
    const [set, legend] = [document.createElement('fieldset'), document.createElement('legend')]

    locked.disabled = true
    set.disabled = true
    legend.append(title)
    set.append(legend, around)
    document.body.append(locked, set, open)
    expect([locked, around, title, open].map(isLocked)).toEqual([true, true, false, false])
  })

  it('is one in the title of a locked form too, where another locked form is around that', () => {
    const inTitle = (button: HTMLButtonElement) => {
      const [set, legend] = [document.createElement('fieldset'), document.createElement('legend')]

      set.disabled = true
      legend.append(button)
      set.append(legend)

      return { set, legend }
    }
    const [held, open] = [document.createElement('button'), document.createElement('button')]
    const outer = [
      inTitle(document.createElement('button')),
      inTitle(document.createElement('button')),
    ]

    outer[0]?.set.append(inTitle(held).set)
    outer[1]?.legend.append(inTitle(open).set)
    document.body.append(...outer.map(({ set }) => set))
    expect([held, open].map(isLocked)).toEqual([true, false])
  })
})
