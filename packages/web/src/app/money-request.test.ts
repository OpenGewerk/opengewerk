import { act, renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { RequestRefused } from '@opengewerk/platform-web/sync'

import {
  clearMoneyRequests,
  readRefusal,
  sendAgain,
  setAside,
  useMoneyRequest,
  useRefusals,
  useUnanswered,
} from './money-request.js'

const page = vi.hoisted(() => ({ turn: 0 }))

vi.mock('@opengewerk/platform-web/sync', () => ({
  accountTurn: () => page.turn,
  stillTurn: (turn: number) => turn === page.turn,
  RequestRefused: class extends Error {
    constructor(
      readonly status: number,
      message: string,
    ) {
      super(message)
    }
  },
}))

beforeEach(clearMoneyRequests)

interface Body {
  readonly key: string
  readonly amountCents: number
}

const form = (what: string, onSettled: () => void = () => undefined) =>
  renderHook(() => useMoneyRequest<Body>(what, onSettled))
const no = new RequestRefused(422, 'So viel ist nicht offen.')
const silence = new RequestRefused(502, '')
const booking = (summary: string) => ({
  summary,
  post: vi.fn<() => Promise<unknown>>(() => Promise.resolve()),
  changed: vi.fn<() => void>(),
})

describe('a request for money', () => {
  it('is shown to the next form for the same thing while it is on its way or lost', () => {
    const first = form('refund a')
    const body = { key: first.result.current.key, amountCents: 2_500 }

    act(() => {
      first.result.current.sending(body, booking('eine Buchung'))
    })
    // The form that sent it goes on with it itself.
    expect(first.result.current.earlier).toBeNull()
    first.unmount()

    const next = form('refund a')

    expect(next.result.current.earlier?.body).toEqual(body)
    // A form for something else has nothing to do with it.
    expect(form('refund b').result.current.earlier).toBeNull()
    // Never its key: entered alike, another booking would be taken for it.
    expect(next.result.current.key).not.toBe(body.key)
  })

  it('is gone with its answer, also one that comes after its form was left', () => {
    const first = form('refund c')
    const body = { key: first.result.current.key, amountCents: 2_500 }

    act(() => {
      first.result.current.sending(body, booking('eine Buchung'))
    })
    first.unmount()

    const next = form('refund c')

    expect(next.result.current.earlier?.body).toEqual(body)

    let closes = true

    act(() => {
      closes = first.result.current.written(body)
    })
    // Left, it has nothing to close any more.
    expect(closes).toBe(false)
    expect(next.result.current.earlier).toBeNull()
  })

  it('leaves the one of the next form alone when its own answer comes late', () => {
    const first = form('refund d')
    const late = { key: first.result.current.key, amountCents: 2_500 }

    act(() => {
      first.result.current.sending(late, booking('eine Buchung'))
    })
    first.unmount()

    const second = form('refund d')
    const body = { key: second.result.current.key, amountCents: 1_000 }

    act(() => {
      second.result.current.forget()
      second.result.current.sending(body, booking('eine Buchung'))
    })
    act(() => {
      first.result.current.written(late)
    })
    second.unmount()

    expect(form('refund d').result.current.earlier?.body).toEqual(body)
  })

  it('draws a new key once it is answered, and keeps it until then', () => {
    const { result } = form('refund e')
    const { key } = result.current

    act(() => {
      result.current.sending({ key, amountCents: 1 }, booking('eine Buchung'))
    })
    expect(result.current.key).toBe(key)
    act(() => {
      result.current.written({ key, amountCents: 1 })
    })
    expect(result.current.key).not.toBe(key)
  })

  it.each([
    { order: 'before the second try is lost', late: 0 },
    { order: 'after the second try was lost', late: 1 },
  ])('stays open when the first try is refused $order', ({ late }) => {
    const first = form('refund g')
    const body = { key: first.result.current.key, amountCents: 2_500 }

    act(() => {
      first.result.current.sending(body, booking('eine Buchung'))
    })
    first.unmount()

    const second = form('refund g')
    const steps = [
      () => {
        second.result.current.failed(body, silence)
      },
      () => {
        first.result.current.failed(body, no)
      },
    ]

    act(() => {
      second.result.current.sending(body, booking('eine Buchung'))
    })
    act(steps[1 - late] as () => void)
    expect(second.result.current.earlier?.body).toEqual(body)
    act(steps[late] as () => void)
    expect(second.result.current.earlier?.body).toEqual(body)
  })

  it('tells the form that still shows it once it is settled from the list', async () => {
    const settled = vi.fn<() => void>()
    const open = form('refund settled', settled)
    const other = vi.fn<() => void>()

    form('refund other', other)

    const loseOne = () => {
      const body = { key: open.result.current.key, amountCents: 2_500 }

      act(() => {
        open.result.current.sending(body, booking('eine Buchung'))
        open.result.current.failed(body, silence)
      })

      return body
    }
    const first = loseOne()

    // Lost, it is open, and the form goes on with it.
    expect(settled).not.toHaveBeenCalled()
    await act(() => sendAgain(first.key))
    expect(settled).toHaveBeenCalledTimes(1)
    // The next booking of this form is another one, and gets a key of its own.
    expect(open.result.current.key).not.toBe(first.key)

    const second = loseOne()

    act(() => {
      setAside(second.key)
    })
    expect(settled).toHaveBeenCalledTimes(2)
    expect(open.result.current.key).not.toBe(second.key)
    expect(other).not.toHaveBeenCalled()
  })

  it('tells a try that comes back late that its form is gone, with nothing left to close', async () => {
    const open: ReturnType<typeof form> = form('refund late yes', () => {
      // As a dialog does that the list closes.
      open.unmount()
    })
    const body = { key: open.result.current.key, amountCents: 2_500 }

    act(() => {
      open.result.current.sending(body, booking('eine Buchung'))
      open.result.current.failed(body, silence)
      open.result.current.sending(body, booking('eine Buchung'))
    })

    const { written } = open.result.current

    await act(() => sendAgain(body.key))

    let stillHere = true

    act(() => {
      stillHere = written(body)
    })
    expect(stillHere).toBe(false)
  })

  it('tells the next form once the booking it asks about is settled, by the list or by its first try', async () => {
    for (const answer of ['list', 'first try'] as const) {
      const settled = vi.fn<() => void>()
      const first = form(`refund ${answer}`)
      const body = { key: first.result.current.key, amountCents: 2_500 }

      act(() => {
        first.result.current.sending(body, booking('eine Buchung'))
      })

      const { written } = first.result.current

      first.unmount()

      const next = form(`refund ${answer}`, settled)

      expect(next.result.current.earlier?.body).toEqual(body)
      // It sends it again, and the other one is answered first.
      act(() => {
        next.result.current.sending(body, booking('eine Buchung'))
      })

      if (answer === 'list') {
        await act(() => sendAgain(body.key))
      } else {
        act(() => {
          written(body)
        })
      }

      expect(settled).toHaveBeenCalledTimes(1)

      let closes = true

      // Its own answer comes late, and says nothing to what is typed in by now.
      act(() => {
        closes = next.result.current.written(body)
      })
      expect(closes).toBe(false)
      expect(settled).toHaveBeenCalledTimes(1)
    }
  })

  it('leaves the next form alone once somebody began another booking in it', () => {
    const settled = vi.fn<() => void>()
    const first = form('refund set aside')
    const body = { key: first.result.current.key, amountCents: 2_500 }

    act(() => {
      first.result.current.sending(body, booking('eine Buchung'))
    })

    const { written } = first.result.current

    first.unmount()

    const next = form('refund set aside', settled)

    act(() => {
      next.result.current.forget()
    })
    act(() => {
      written(body)
    })
    expect(settled).not.toHaveBeenCalled()

    // Nor where its answer was lost, and somebody put it aside here.
    const lost = { key: next.result.current.key, amountCents: 2_500 }

    act(() => {
      next.result.current.sending(lost, booking('eine Buchung'))
      next.result.current.failed(lost, silence)
    })
    next.unmount()

    const last = form('refund set aside', settled)

    act(() => {
      last.result.current.forget()
    })
    expect(last.result.current.earlier).toBeNull()
    expect(settled).not.toHaveBeenCalled()
  })

  it('goes on with the next booking to ask about, where there is another one', async () => {
    const settled = vi.fn<() => void>()
    const bodies = ['one', 'two'].map(() => {
      const left = form('refund twice')
      const body = { key: left.result.current.key, amountCents: 2_500 }

      act(() => {
        left.result.current.sending(body, booking('eine Buchung'))
        left.result.current.failed(body, silence)
      })
      left.unmount()

      return body
    })
    const next = form('refund twice', settled)

    expect(next.result.current.earlier?.body).toEqual(bodies[0])
    await act(() => sendAgain(String(bodies[0]?.key)))
    expect(settled).not.toHaveBeenCalled()
    expect(next.result.current.earlier?.body).toEqual(bodies[1])
  })

  it('tells a form nothing it says itself, written or refused', () => {
    const settled = vi.fn<() => void>()
    const open = form('refund itself', settled)

    for (const answer of ['written', 'failed'] as const) {
      const body = { key: open.result.current.key, amountCents: 2_500 }

      act(() => {
        open.result.current.sending(body, booking('eine Buchung'))

        if (answer === 'written') {
          open.result.current.written(body)
        } else {
          open.result.current.failed(body, no)
        }
      })
    }

    expect(settled).not.toHaveBeenCalled()
  })

  it('is settled by a no to the try that came after one was lost', () => {
    const { result } = form('refund h')
    const body = { key: result.current.key, amountCents: 2_500 }

    act(() => {
      result.current.sending(body, booking('eine Buchung'))
      result.current.failed(body, silence)
    })
    expect(form('refund h').result.current.earlier?.body).toEqual(body)
    act(() => {
      result.current.sending(body, booking('eine Buchung'))
      result.current.failed(body, no)
    })
    expect(form('refund h').result.current.earlier).toBeNull()
  })

  it('says a no in the list where its form was left before the answer, and only there', () => {
    const said = renderHook(() => useRefusals())
    const late = (what: string, leave: boolean) => {
      const { result, unmount } = form(what)
      const body = { key: result.current.key, amountCents: 2_500 }

      act(() => {
        result.current.sending(body, booking(what))
      })

      if (leave) {
        unmount()
      }

      act(() => {
        result.current.failed(body, no)
      })
    }

    // The form is there and says it itself.
    late('refund q', false)
    expect(said.result.current).toEqual([])
    late('refund r', true)
    expect(said.result.current).toMatchObject([
      { summary: 'refund r', reason: 'So viel ist nicht offen.' },
    ])
  })

  it.each([
    { how: 'refused', error: no },
    { how: 'lost', error: silence },
  ])(
    'is still told of when it is $how after another booking was begun beside it',
    ({ how, error }) => {
      const list = renderHook(() => useUnanswered())
      const said = renderHook(() => useRefusals())
      const first = form('refund s')
      const body = { key: first.result.current.key, amountCents: 2_500 }

      act(() => {
        first.result.current.sending(body, booking('die erste'))
      })
      first.unmount()

      const second = form('refund s')
      const other = { key: second.result.current.key, amountCents: 1_000 }

      act(() => {
        second.result.current.forget()
      })
      // Set aside, the form asks about it no more and sends one of its own.
      expect(second.result.current.earlier).toBeNull()
      act(() => {
        second.result.current.sending(other, booking('die zweite'))
        first.result.current.failed(body, error)
      })
      expect(said.result.current.map((each) => each.summary)).toEqual(
        how === 'refused' ? ['die erste'] : [],
      )
      expect(list.result.current.map((each) => each.summary)).toEqual(
        how === 'lost' ? ['die erste'] : [],
      )
      // The second one is untouched by that, and asked about by the next form.
      second.unmount()
      expect(form('refund s').result.current.earlier?.body).toEqual(other)
    },
  )

  it('is gone once somebody looked what became of it, where no try is on its way', () => {
    const list = renderHook(() => useUnanswered())
    const first = form('refund t')
    const body = { key: first.result.current.key, amountCents: 2_500 }

    act(() => {
      first.result.current.sending(body, booking('die erste'))
      first.result.current.failed(body, silence)
    })
    first.unmount()

    const second = form('refund t')

    expect(list.result.current).toHaveLength(1)
    act(() => {
      second.result.current.forget()
    })
    expect(list.result.current).toEqual([])
    expect(form('refund t').result.current.earlier).toBeNull()
  })

  it('keeps its words from the first time when it is sent again', () => {
    const first = form('refund o')
    const body = { key: first.result.current.key, amountCents: 2_500 }

    act(() => {
      first.result.current.sending(body, booking('Zahlung, Rechnung RE-1'))
      first.result.current.failed(body, silence)
    })
    first.unmount()

    const second = form('refund o')

    act(() => {
      second.result.current.sending(body, booking('Zahlung'))
      second.result.current.failed(body, silence)
    })
    expect(second.result.current.earlier?.booking.summary).toBe('Zahlung, Rechnung RE-1')
  })

  it('says nothing about a try that failed once another one was written', () => {
    const first = form('refund i')
    const body = { key: first.result.current.key, amountCents: 2_500 }

    act(() => {
      first.result.current.sending(body, booking('eine Buchung'))
    })
    first.unmount()

    const second = form('refund i')
    let open = true

    act(() => {
      second.result.current.sending(body, booking('eine Buchung'))
      first.result.current.written(body)
      open = second.result.current.failed(body, silence)
    })
    expect(open).toBe(false)
    expect(second.result.current.earlier).toBeNull()
  })

  it('is listed with its words once an answer was lost, and sent again without its form', async () => {
    const list = renderHook(() => useUnanswered())
    const { result, unmount } = form('refund j')
    const body = { key: result.current.key, amountCents: 2_500 }
    const sent = booking('Rückzahlung von 25,00 €')

    act(() => {
      result.current.sending(body, sent)
    })
    // On its way it may be answered yet.
    expect(list.result.current).toEqual([])
    act(() => {
      result.current.failed(body, silence)
    })
    unmount()
    expect(list.result.current).toEqual([
      { key: body.key, summary: 'Rückzahlung von 25,00 €', running: false },
    ])

    let answer: (value: unknown) => void = () => undefined
    let refuse: (error: unknown) => void = () => undefined
    const outstanding = () =>
      new Promise((resolve, reject) => {
        answer = resolve
        refuse = reject
      })
    const trying = async (end: () => void) => {
      let said: string | null = ''

      sent.post.mockImplementationOnce(outstanding)
      await act(async () => {
        const sending = sendAgain(body.key)

        await Promise.resolve()
        // It stays in the list while it is on its way once more.
        expect(list.result.current).toHaveLength(1)
        end()
        said = await sending
      })

      return said
    }

    expect(
      await trying(() => {
        refuse(silence)
      }),
    ).toMatch(/Ob die Anfrage angekommen ist, ist offen/)
    expect(list.result.current).toEqual([
      { key: body.key, summary: 'Rückzahlung von 25,00 €', running: false },
    ])
    expect(sent.changed).not.toHaveBeenCalled()
    expect(
      await trying(() => {
        answer({})
      }),
    ).toBeNull()
    expect(list.result.current).toEqual([])
    expect(sent.post).toHaveBeenCalledTimes(2)
    expect(sent.changed).toHaveBeenCalledTimes(1)
  })

  it('leaves the list with a no, when it is set aside, and for the next account', async () => {
    const list = renderHook(() => useUnanswered())
    const lose = (what: string) => {
      const { result, unmount } = form(what)
      const body = { key: result.current.key, amountCents: 2_500 }
      const sent = booking(what)

      act(() => {
        result.current.sending(body, sent)
        result.current.failed(body, silence)
      })
      unmount()

      return { ...sent, key: body.key }
    }
    const refused = lose('refund k')

    const aside = lose('refund l')
    const open = lose('refund m')

    refused.post.mockRejectedValueOnce(no)
    await act(async () => {
      await sendAgain(refused.key)
    })

    // Said until somebody has read it, also where the list was left meanwhile.
    const said = renderHook(() => useRefusals())

    expect(said.result.current).toMatchObject([
      { summary: 'refund k', reason: 'So viel ist nicht offen.' },
    ])
    expect(refused.changed).toHaveBeenCalledTimes(1)
    act(() => {
      readRefusal(said.result.current[0]?.key ?? '')
    })
    expect(said.result.current).toEqual([])
    act(() => {
      setAside(aside.key)
    })
    expect(list.result.current.map((each) => each.key)).toEqual([open.key])

    const another = lose('refund p')

    another.post.mockRejectedValueOnce(no)
    await act(async () => {
      await sendAgain(another.key)
    })
    expect(said.result.current).toHaveLength(1)
    page.turn += 1
    list.rerender()
    said.rerender()
    expect(list.result.current).toEqual([])
    expect(said.result.current).toEqual([])

    const theirs = lose('refund m')

    page.turn += 1
    await act(async () => {
      await sendAgain(theirs.key)
    })
    expect(theirs.post).not.toHaveBeenCalled()

    // Refused after the account changed, it is nothing to the next one.
    const late = lose('refund n')

    late.post.mockImplementationOnce(() => {
      page.turn += 1

      return Promise.reject(no)
    })
    await act(async () => {
      await sendAgain(late.key)
    })
    expect(said.result.current).toEqual([])
  })

  it('is nothing to the next account on the same page', () => {
    const first = form('refund f')

    act(() => {
      first.result.current.sending(
        { key: first.result.current.key, amountCents: 2_500 },
        booking('eine Buchung'),
      )
    })
    first.unmount()
    page.turn += 1

    expect(form('refund f').result.current.earlier).toBeNull()
  })
})
