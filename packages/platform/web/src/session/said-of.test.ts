import { act, renderHook } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { afterEach, describe, expect, it } from 'vitest'

import { type SaidOf, useSaidOf, useStill } from './said-of.js'

function opened(stands: string) {
  const { result, rerender } = renderHook((now: string) => useSaidOf<string>(now), {
    initialProps: stands,
  })

  return {
    said: () => result.current[0],
    /** The answer to something sent now, which may come after other things were read. */
    sent: () => {
      const say = result.current[1]

      return (said: string | null, of?: SaidOf) => {
        act(() => {
          say(said, of)
        })
      }
    },
    settled: (own?: boolean) => {
      act(() => {
        result.current[2](own)
      })
    },
    rounds: () => result.current[3],
    reads: rerender,
    /** That the change is read comes to be drawn together with what was read. */
    settledWith: (now: string) => {
      act(() => {
        result.current[2]()
        rerender(now)
      })
    },
  }
}

describe('what a form said last', () => {
  it('stands until something else is read', () => {
    const form = opened('a')

    form.sent()('Verbindung geht.', 'sent')
    form.reads('a')
    expect(form.said()).toBe('Verbindung geht.')
    form.reads('b')
    expect(form.said()).toBeNull()
  })

  it('stays with the change of its own save, and goes with the next one', () => {
    const form = opened('a')

    form.sent()('Gespeichert.', 'change')
    expect(form.said()).toBe('Gespeichert.')
    form.reads('b')
    expect(form.said()).toBe('Gespeichert.')
    form.reads('c')
    expect(form.said()).toBeNull()
  })

  it('stays with the change of its own save, also where both are drawn at once', () => {
    const form = opened('a')

    form.sent()('Gespeichert.', 'change')
    form.settledWith('b')
    expect(form.said()).toBe('Gespeichert.')
    form.reads('c')
    expect(form.said()).toBeNull()
  })

  it('goes where somebody else has saved since, also where that looks as if nothing was read', () => {
    const form = opened('a')

    form.sent()('Gespeichert.', 'change')
    expect(form.rounds()).toBe(0)
    form.settled(false)
    expect(form.said()).toBeNull()
    // What begins with what stands is drawn anew by it.
    expect(form.rounds()).toBe(1)
  })

  it('goes with the first change of somebody else after a save that changed nothing', () => {
    const form = opened('a')

    form.sent()('Gespeichert.', 'change')
    form.settled()
    expect(form.said()).toBe('Gespeichert.')
    form.reads('b')
    expect(form.said()).toBeNull()
  })

  it('leaves what is said of the state by now, where the answer to a check comes too late', () => {
    const form = opened('a')
    const checked = form.sent()

    form.reads('b')
    form.sent()('Gespeichert.')
    checked('Verbindung geht.', 'sent')
    expect(form.said()).toBe('Gespeichert.')
  })

  it('leaves it also where both answers come at once', () => {
    const { result, rerender } = renderHook((now: string) => useSaidOf<string>(now), {
      initialProps: 'a',
    })
    const checked = result.current[1]

    rerender('b')
    act(() => {
      result.current[1]('Gespeichert.')
      checked('Verbindung geht.', 'sent')
    })
    expect(result.current[0]).toBe('Gespeichert.')
  })

  it('is said also where something else was read before the answer', () => {
    const form = opened('a')
    const refused = form.sent()

    form.reads('b')
    refused('Abgelehnt.')
    expect(form.said()).toBe('Abgelehnt.')
    form.reads('c')
    expect(form.said()).toBeNull()

    const saved = form.sent()

    form.reads('d')
    saved('Gespeichert.', 'change')
    form.reads('e')
    expect(form.said()).toBe('Gespeichert.')
    form.reads('f')
    expect(form.said()).toBeNull()
  })

  it('is not said of a check of what no longer stands there', () => {
    const form = opened('a')
    const checked = form.sent()

    form.reads('b')
    checked('Verbindung geht.', 'sent')
    expect(form.said()).toBeNull()
  })

  it('can be taken back', () => {
    const form = opened('a')

    form.sent()('Gespeichert.')
    form.sent()(null)
    expect(form.said()).toBeNull()
  })
})

/** A form with a text beside its button, as it is drawn anew after each save. */
const drawn = () => {
  const form = document.createElement('form')
  const [text, button] = [document.createElement('p'), document.createElement('button')]

  text.textContent = 'Was hier steht.'
  button.type = 'button'
  button.textContent = 'Speichern'
  form.append(text, button)

  return { form, text, button }
}

describe('the focus of a form that is drawn anew after its save', () => {
  afterEach(() => {
    document.body.replaceChildren()
  })

  /** Saves by the keyboard, `goes` meanwhile, and gives back the new form. */
  const saves = async (goes: (old: ReturnType<typeof drawn>) => Promise<void> | void) => {
    const [old, next] = [drawn(), drawn()]
    const { rerender } = renderHook(({ saving }) => useStill('Nord', saving, 0), {
      initialProps: { saving: false },
    })

    document.body.append(old.form)
    old.button.focus()
    rerender({ saving: true })
    await goes(old)
    old.form.replaceWith(next.form)
    rerender({ saving: false })

    return next
  }

  it('goes back to the button it was at', async () => {
    const { button } = await saves(() => {})

    expect(document.activeElement).toBe(button)
  })

  it.each([
    [
      'Enter',
      (button: HTMLElement) => {
        button.click()
      },
    ],
    ['the mouse', (button: HTMLElement) => userEvent.click(button)],
  ])('goes back where %s has clicked the button itself', async (_, clicks) => {
    const { button } = await saves((old) => clicks(old.button))

    expect(document.activeElement).toBe(button)
  })

  it('goes back from a question that is answered', async () => {
    const { button } = await saves(async () => {
      const question = document.createElement('div')
      const [text, yes] = [document.createElement('p'), document.createElement('button')]

      question.setAttribute('role', 'alertdialog')
      question.append(text, yes)
      document.body.append(question)
      await userEvent.click(yes)
      await userEvent.click(text)
      question.remove()
    })

    expect(document.activeElement).toBe(button)
  })

  it('goes back from a notice that had it for a moment', async () => {
    const { button } = await saves((old) => {
      old.text.tabIndex = -1
      old.text.focus()
    })

    expect(document.activeElement).toBe(button)
  })

  it('stays away from who has clicked a text of the form, which went with it', async () => {
    await saves((old) => userEvent.click(old.text))

    expect(document.activeElement).toBe(document.body)
  })
})
