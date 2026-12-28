import { QueryClient, QueryClientProvider, useMutation, useQuery } from '@tanstack/react-query'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { Confirm } from '../components/confirm.js'
import { readAnew } from '../session/read-anew.js'
import { RequestRefused } from '../sync/transport.js'
import { AsRead, UntilRead } from './from-before.js'

/**
 * A page of settings over what it asked for: a form that saves, and is held
 * until the state after the save is read. What the server answers is in the
 * hands of each test.
 */

const sentence = /ließ sich nicht laden/

let queries: QueryClient
let answer: () => Promise<string>

function Form({ kept }: { readonly kept: string }) {
  const [typed, setTyped] = useState(kept)
  const save = useMutation({
    mutationFn: () => Promise.resolve(),
    onSuccess: () => readAnew(queries, ['kept']),
  })

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault()
        save.mutate()
      }}
    >
      <p>{`Es gilt ${kept}.`}</p>
      <input
        aria-label="Wert"
        value={typed}
        disabled={save.isPending}
        onChange={(event) => {
          setTyped(event.target.value)
        }}
      />
      <button type="submit" disabled={save.isPending}>
        {save.isPending ? 'Wird gespeichert' : 'Speichern'}
      </button>
    </form>
  )
}

/** With `rebuilt`, the form is another one for every state, as that of the mail server is. */
function Page({ locked, rebuilt }: { readonly locked?: boolean; readonly rebuilt?: boolean }) {
  const asked = useQuery({ queryKey: ['kept'], queryFn: () => answer() })

  return (
    <AsRead
      asked={asked}
      otherwise="Der Wert kam nicht an."
      {...(locked === undefined ? {} : { locked })}
    >
      {(kept) => <Form key={rebuilt ? kept : 'one'} kept={kept} />}
    </AsRead>
  )
}

function open(props: { readonly locked?: boolean; readonly rebuilt?: boolean } = {}) {
  render(
    <QueryClientProvider client={queries}>
      <Page {...props} />
    </QueryClientProvider>,
  )
}

const field = () => screen.getByLabelText<HTMLInputElement>('Wert')
const failing = () => Promise.reject(new TypeError('fetch failed'))
const again = () => act(() => queries.invalidateQueries({ queryKey: ['kept'] }))

beforeEach(() => {
  queries = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  answer = () => Promise.resolve('eins')
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('what there is to see of what a page asked for', () => {
  it('is a sentence until it is there, and the sentence of the page where it never came', async () => {
    let fail: (error: Error) => void = () => undefined

    answer = () =>
      new Promise((_, reject) => {
        fail = reject
      })
    open()
    expect(screen.getByText('Wird geladen.')).toBeTruthy()
    act(() => {
      fail(new TypeError('fetch failed'))
    })
    expect(await screen.findByText('Der Wert kam nicht an.')).toBeTruthy()
  })

  it('is what the server says where it refuses, also where something was read before', async () => {
    open()
    await screen.findByLabelText('Wert')
    answer = () => Promise.reject(new RequestRefused(403, 'Dafür fehlt das Recht.'))
    await again()
    expect(await screen.findByText('Dafür fehlt das Recht.')).toBeTruthy()
    expect(screen.queryByLabelText('Wert')).toBeNull()
  })

  it('stays with what is typed where it could not be read anew, held until it is', async () => {
    const person = userEvent.setup()

    open()
    await person.type(await screen.findByLabelText('Wert'), ' und zwei')
    answer = failing
    await again()
    expect((await screen.findByText(sentence)).textContent).toContain('Ändern lässt es sich erst')
    expect(field().value).toBe('eins und zwei')
    expect(field().matches(':disabled') || field().closest('fieldset[disabled]')).toBeTruthy()

    answer = () => Promise.resolve('drei')
    await person.click(screen.getByRole('button', { name: 'Noch einmal laden' }))
    expect(await screen.findByText('Es gilt drei.')).toBeTruthy()
    expect(screen.queryByText(sentence)).toBeNull()
    expect(field().value).toBe('eins und zwei')
    expect(field().closest('fieldset[disabled]')).toBeNull()
  })

  it('gives the way out the focus also where the question is open from the start', () => {
    const leave = vi.fn()

    render(
      <UntilRead asked={{ isError: false }}>
        <Confirm open title="Wert löschen?" confirm="Löschen" onConfirm={leave} onCancel={leave}>
          Danach gibt es ihn nicht mehr.
        </Confirm>
      </UntilRead>,
    )
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Abbrechen' }))
  })

  it('leaves the way out of a question that is open, and only that', async () => {
    const person = userEvent.setup()
    const done = vi.fn()

    function Asking() {
      const [asking, setAsking] = useState(false)

      return (
        <>
          <button
            type="button"
            onClick={() => {
              setAsking(true)
            }}
          >
            Löschen
          </button>
          <Confirm
            open={asking}
            title="Wert löschen?"
            confirm="Endgültig löschen"
            onConfirm={done}
            onCancel={() => {
              setAsking(false)
            }}
          >
            Danach gibt es ihn nicht mehr.
          </Confirm>
        </>
      )
    }

    function Asked() {
      const asked = useQuery({ queryKey: ['kept'], queryFn: () => answer() })

      return (
        <AsRead asked={asked} otherwise="Der Wert kam nicht an.">
          {() => <Asking />}
        </AsRead>
      )
    }

    const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name })
    const isHeld = (element: HTMLElement) =>
      element.matches(':disabled') ||
      element.closest('fieldset[disabled]') !== null ||
      element.getAttribute('aria-disabled') === 'true'

    render(
      <QueryClientProvider client={queries}>
        <Asked />
      </QueryClientProvider>,
    )
    await person.click(await screen.findByRole('button', { name: 'Löschen' }))
    expect(isHeld(button('Endgültig löschen'))).toBe(false)
    answer = failing
    await again()
    await screen.findByText(sentence)
    expect([isHeld(button('Endgültig löschen')), isHeld(button('Abbrechen'))]).toEqual([
      true,
      false,
    ])
    await person.click(button('Endgültig löschen'))
    expect(done).not.toHaveBeenCalled()
    await person.click(button('Abbrechen'))
    expect(screen.queryByRole('alertdialog')).toBeNull()
  })

  it('says nothing of changing to whoever may not', async () => {
    open({ locked: false })
    await screen.findByLabelText('Wert')
    answer = failing
    await again()
    expect((await screen.findByText(sentence)).textContent).not.toContain('Ändern')
  })
})

describe('the focus of a form that is held after it saved', () => {
  /** A browser takes the focus from what is locked, and gives it none meanwhile. */
  function asInABrowser() {
    const { focus } = HTMLElement.prototype
    const { setAttribute } = Element.prototype

    vi.spyOn(Element.prototype, 'setAttribute').mockImplementation(function (
      this: Element,
      ...[attribute, value]
    ) {
      if (attribute === 'disabled' && this.contains(document.activeElement)) {
        ;(document.activeElement as HTMLElement).blur()
      }

      setAttribute.call(this, attribute, value)
    })
    vi.spyOn(HTMLElement.prototype, 'focus').mockImplementation(function (this: HTMLElement) {
      if (!this.hasAttribute('disabled') && this.closest('fieldset[disabled]') === null) {
        focus.call(this)
      }
    })
  }

  /** Saved, and the state after it could not be read. The form stays busy until it is. */
  const savedAndUnread = (rebuilt = false) =>
    leftIn(async (person) => {
      // Out of the field, which is locked from here on.
      await person.keyboard('{Enter}')
    }, rebuilt)

  async function leftIn(
    unread: (person: ReturnType<typeof userEvent.setup>) => Promise<unknown>,
    rebuilt = false,
  ) {
    const person = userEvent.setup()

    asInABrowser()
    open({ rebuilt })
    await screen.findByLabelText('Wert')
    answer = failing
    await person.click(field())
    await unread(person)
    await screen.findByText(sentence)
    expect(document.activeElement?.getAttribute('role')).toBe('status')

    return person
  }

  it('waits in the notice, and goes back as soon as the field takes it', async () => {
    const person = await savedAndUnread()

    // By itself, and not only with the form around it.
    expect(field().disabled).toBe(true)
    answer = () => Promise.resolve('drei')
    await person.click(screen.getByRole('button', { name: 'Noch einmal laden' }))
    await waitFor(() => {
      expect(screen.queryByText(sentence)).toBeNull()
    })
    expect(document.activeElement).toBe(field())
  })

  it('waits in the notice above its own form, where that of another one failed as well', async () => {
    asInABrowser()
    render(
      <QueryClientProvider client={queries}>
        <section aria-label="oben">
          <Page />
        </section>
        <section aria-label="unten">
          <Page />
        </section>
      </QueryClientProvider>,
    )

    const parts = ['oben', 'unten'].map((name) => screen.getByRole('region', { name }))

    await screen.findAllByLabelText('Wert')

    for (const part of parts) {
      answer = () => Promise.resolve('eins')
      await again()
      await userEvent.setup().click(within(part).getByLabelText('Wert'))
      answer = failing
      await again()
      await within(part).findByText(sentence)
      expect(document.activeElement).toBe(within(part).getByRole('status'))
    }
  })

  it('is not taken by the notice of another form while this one only saves', async () => {
    asInABrowser()

    const other = new QueryClient({ defaultOptions: { queries: { retry: false } } })

    render(
      <>
        <QueryClientProvider client={other}>
          <section aria-label="oben">
            <Page />
          </section>
        </QueryClientProvider>
        <QueryClientProvider client={queries}>
          <section aria-label="unten">
            <Page />
          </section>
        </QueryClientProvider>
      </>,
    )

    const [above, below] = ['oben', 'unten'].map((name) =>
      within(screen.getByRole('region', { name })),
    )

    await screen.findAllByLabelText('Wert')
    await userEvent.setup().click(below!.getByLabelText('Wert'))
    // Held by its own save, which has not failed.
    act(() => {
      below!.getByLabelText('Wert').setAttribute('disabled', '')
    })
    answer = failing
    await act(() => other.invalidateQueries({ queryKey: ['kept'] }))
    expect(await above!.findByText(sentence)).toBeTruthy()
    expect(below!.queryByText(sentence)).toBeNull()
    expect(document.activeElement).toBe(document.body)
  })

  it('goes to the same field of a form that was drawn anew with what was read', async () => {
    const person = await savedAndUnread(true)
    const before = field()

    answer = () => Promise.resolve('drei')
    await person.click(screen.getByRole('button', { name: 'Noch einmal laden' }))
    expect(await screen.findByText('Es gilt drei.')).toBeTruthy()
    expect(field()).not.toBe(before)
    expect(document.activeElement).toBe(field())
  })

  it('goes to the button of a form that was drawn anew, which said what it was doing when it was left', async () => {
    const person = await leftIn(async (somebody) => {
      await somebody.click(screen.getByRole('button', { name: 'Speichern' }))
    }, true)

    expect(screen.getByRole('button', { name: 'Wird gespeichert' })).toBeTruthy()
    answer = () => Promise.resolve('drei')
    await person.click(screen.getByRole('button', { name: 'Noch einmal laden' }))
    expect(await screen.findByText('Es gilt drei.')).toBeTruthy()
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Speichern' }))
  })

  it('goes back also where the field stays locked a moment longer than the notice stands', async () => {
    const person = await leftIn(again)

    // Its own lock, as that of a form that is not done saving.
    act(() => {
      field().setAttribute('disabled', '')
    })
    answer = () => Promise.resolve('drei')
    await person.click(screen.getByRole('button', { name: 'Noch einmal laden' }))
    await waitFor(() => {
      expect(screen.queryByText(sentence)).toBeNull()
    })
    expect(document.activeElement).toBe(document.body)
    act(() => {
      field().removeAttribute('disabled')
    })
    await waitFor(() => {
      expect(document.activeElement).toBe(field())
    })
  })

  it('waits there as well for whoever was in the field when it was locked without saving', async () => {
    const person = await leftIn(again)

    answer = () => Promise.resolve('drei')
    await person.click(screen.getByRole('button', { name: 'Noch einmal laden' }))
    await waitFor(() => {
      expect(document.activeElement).toBe(field())
    })
  })

  it('stays where it is where somebody has left the field while it was saving', async () => {
    const person = userEvent.setup()
    let fail: (error: Error) => void = () => undefined

    asInABrowser()
    open()
    await screen.findByLabelText('Wert')
    answer = () =>
      new Promise((_, reject) => {
        fail = reject
      })
    await person.click(field())
    await person.keyboard('{Enter}')
    await waitFor(() => {
      expect(field().disabled).toBe(true)
    })
    // Nothing there takes the focus, and it is not the field either.
    await person.click(screen.getByText('Es gilt eins.'))
    act(() => {
      fail(new TypeError('fetch failed'))
    })
    await screen.findByText(sentence)
    expect(document.activeElement).toBe(document.body)
  })

  it.each([
    ['is somewhere else', false],
    ['was, and clicked past everything since', true],
  ])('does not go back once somebody %s', async (_, past) => {
    const person = await leftIn(again)
    const elsewhere = document.body.appendChild(document.createElement('input'))

    act(() => {
      field().setAttribute('disabled', '')
    })
    answer = () => Promise.resolve('drei')
    await person.click(screen.getByRole('button', { name: 'Noch einmal laden' }))
    await waitFor(() => {
      expect(screen.queryByText(sentence)).toBeNull()
    })
    // Still to come back, which is what must not happen now.
    expect([field().disabled, document.activeElement]).toEqual([true, document.body])
    elsewhere.focus()

    if (past) {
      await person.click(screen.getByText('Es gilt drei.'))
      elsewhere.blur()
    }

    act(() => {
      field().removeAttribute('disabled')
    })
    await act(() => new Promise((done) => setTimeout(done, 20)))
    expect(document.activeElement).toBe(past ? document.body : elsewhere)
    elsewhere.remove()
  })
})
