import type { UseQueryResult } from '@tanstack/react-query'
import { TriangleAlert } from 'lucide-react'
import { type ReactNode, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'

import { Button } from '../components/button.js'
import { HeldFormContext } from '../components/held.js'
import { isRefusedForGood, RequestRefused } from '../sync/transport.js'
import { NoteBox } from './kit.js'
import { SettingsText } from './settings.js'

/**
 * Whether a screen has nothing to show of what it asked for: it never came, or
 * the server says no to it now. One that only failed this time leaves what was
 * read before, and with it whatever somebody is typing.
 */
export function missing(asked: Pick<UseQueryResult, 'data' | 'isError' | 'error'>): boolean {
  return asked.isError && (asked.data === undefined || isRefusedForGood(asked.error))
}

/**
 * What of a form is another than when it opened. Only that goes out: the rest
 * may have been changed by somebody else since, and would be taken back.
 */
export function changedSince<Fields extends object>(
  before: object,
  fields: Fields,
): Partial<Fields> | null {
  const stood = before as Readonly<Record<string, unknown>>
  const orNone = (value: unknown) => (value === undefined || value === '' ? null : value)
  const changed = Object.entries(fields).filter(
    ([field, value]) => orNone(value) !== orNone(stood[field]),
  )

  return changed.length === 0 ? null : (Object.fromEntries(changed) as Partial<Fields>)
}

/** Whether a field or a button takes no focus, by itself or with the form around it. */
function isLocked(element: HTMLElement): boolean {
  return element.closest(':disabled, fieldset[disabled]') !== null
}

/** What a control is called for a person: by its label, and a button by its text. */
function nameOf(control: HTMLElement): string | null {
  const labels = 'labels' in control ? (control as HTMLInputElement).labels : null

  return control.getAttribute('aria-label') ?? labels?.[0]?.textContent ?? control.textContent
}

/**
 * The way back to a field, also where its form was drawn anew with what was
 * read: the same control goes by the same name there, at the same place among
 * those that share it. Where none goes by that name any more, as a button that
 * said what it was doing, it is told by its place alone, on a page with as many
 * of its kind as before.
 */
function wayTo(field: HTMLElement): () => HTMLElement | null {
  const name = nameOf(field)
  const all = () =>
    [...document.querySelectorAll<HTMLElement>(field.tagName)].filter(
      // Not that of the notice, which is gone by then.
      (each) => each.closest('[role="status"]') === null,
    )
  const alike = () => all().filter((each) => nameOf(each) === name)
  const place = alike().indexOf(field)
  const [many, at] = [all().length, all().indexOf(field)]

  return () => {
    if (field.isConnected) {
      return field
    }

    const now = all()

    return alike()[place] ?? (now.length === many ? (now[at] ?? null) : null)
  }
}

/**
 * Whether it is this notice that says why a field is locked, where a page has
 * several: the last one above the field. A field among forms that are not held
 * is locked by its own save, and none of the notices is about that.
 */
function isWhy(notice: Element | null, field: HTMLElement): boolean {
  if (
    field.closest('[data-until-read]') !== null &&
    field.closest('[data-until-read][disabled]') === null
  ) {
    return false
  }

  const above = [...document.querySelectorAll('[data-locks]')].findLast(
    (each) => (each.compareDocumentPosition(field) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0,
  )

  return above === undefined || above === notice
}

/**
 * Puts the focus back where it was, as soon as that takes one again: a form
 * that saves stays locked a moment longer than the notice stands. Not once
 * somebody has gone anywhere else, or clicked past it. The answer stops the
 * waiting.
 */
function giveBack(find: () => HTMLElement | null): (() => void) | undefined {
  const to = find()

  if (to === null || !isLocked(to)) {
    to?.focus()

    return
  }

  const watching = new MutationObserver(() => {
    const now = find()

    if (now !== null && !isLocked(now)) {
      stop()
      now.focus()
    }
  })
  const stop = () => {
    watching.disconnect()
    document.removeEventListener('click', stop)
    document.removeEventListener('focusin', stop)
  }

  watching.observe(document.body, {
    attributes: true,
    attributeFilter: ['disabled'],
    childList: true,
    subtree: true,
  })
  document.addEventListener('click', stop)
  document.addEventListener('focusin', stop)

  return stop
}

/**
 * Said above what was read before, where reading it anew failed, with a way to
 * ask again. `locked` where nothing can be changed until that worked.
 *
 * A field that is locked while somebody is in it loses the focus, and whoever
 * goes by the keyboard would start at the top of the page: the focus waits
 * here, and goes back into the field once it is open again. Only from here:
 * whoever went anywhere else meanwhile stays there.
 */
export function FromBefore({
  asked,
  locked = false,
}: {
  readonly asked: Pick<UseQueryResult, 'isError' | 'isFetching' | 'refetch'>
  readonly locked?: boolean
}) {
  const notice = useRef<HTMLDivElement>(null)
  const [failed, setFailed] = useState(false)
  const [left, setLeft] = useState<Element | null>(null)
  // Who had the focus last, also where the browser has taken it since.
  const last = useRef<Element | null>(null)
  const back = useRef<(() => HTMLElement | null) | null>(null)
  // Whether the focus was here last, in the notice or on its button.
  const waits = useRef(false)

  // A form that saves locks its field before anything has failed, and nobody
  // has the focus by the time it does. Whoever clicks past it has left.
  useEffect(() => {
    const came = (event: Event) => {
      last.current = event.target instanceof Element ? event.target : null
    }
    const clicked = (event: MouseEvent) => {
      // Enter in a field clicks the button that saves, with no pointer anywhere.
      if (event.detail === 0) {
        return
      }

      if (!(event.target instanceof Node) || last.current?.contains(event.target) !== true) {
        last.current = null
      }
    }

    document.addEventListener('focusin', came)
    document.addEventListener('click', clicked)

    return () => {
      document.removeEventListener('focusin', came)
      document.removeEventListener('click', clicked)
    }
  }, [])

  // Looked up before the field is locked: a browser takes the focus with it.
  if (asked.isError !== failed) {
    setFailed(asked.isError)

    if (asked.isError) {
      setLeft(document.activeElement)
    }
  }

  // Whoever clicks somewhere else meanwhile left, also where nothing there
  // takes the focus. Not whoever only scrolls with a finger, and a click into a
  // locked field is none to a browser.
  useEffect(() => {
    if (!failed) {
      return
    }

    const went = (event: Event) => {
      waits.current =
        event.target instanceof Node && notice.current?.contains(event.target) === true
    }

    document.addEventListener('click', went)
    document.addEventListener('focusin', went)

    return () => {
      document.removeEventListener('click', went)
      document.removeEventListener('focusin', went)
    }
  }, [failed])

  useLayoutEffect(() => {
    if (failed) {
      const from = left === document.body ? last.current : left

      const field = from instanceof HTMLElement && from.isConnected ? from : null

      back.current = field === null ? null : wayTo(field)

      if (field !== null && isLocked(field) && isWhy(notice.current, field)) {
        notice.current?.focus()
        waits.current = true
      }

      return
    }

    if (waits.current && back.current !== null) {
      waits.current = false

      return giveBack(back.current)
    }
  }, [failed, left])

  return asked.isError ? (
    // It stays in sight: a form far down that waits for it says nothing itself.
    <div
      ref={notice}
      role="status"
      data-locks={locked ? '' : undefined}
      tabIndex={-1}
      className="sticky top-[calc(var(--sticky-top)+8px)] z-10"
    >
      <NoteBox
        tone="waiting"
        icon={TriangleAlert}
        action={
          <Button
            size="small"
            disabled={asked.isFetching}
            onClick={() => {
              void asked.refetch()
            }}
          >
            Noch einmal laden
          </Button>
        }
      >
        Der neue Stand ließ sich nicht laden. Hier steht, was zuletzt geladen wurde.
        {locked ? ' Ändern lässt es sich erst wieder, wenn er da ist.' : null}
      </NoteBox>
    </div>
  ) : null
}

/**
 * Holds the forms of settings over what was read before, where reading it anew
 * failed: somebody else may have changed them, and what goes out of the old
 * state would undo that. What is typed stays, and a question that is open can
 * still be left.
 */
export function UntilRead({
  asked,
  children,
}: {
  readonly asked: Pick<UseQueryResult, 'isError'>
  readonly children: ReactNode
}) {
  const [beside, setBeside] = useState<HTMLElement | null>(null)
  const locked = asked.isError
  const form = useMemo(() => ({ locked, beside }), [locked, beside])

  return (
    <HeldFormContext.Provider value={form}>
      <fieldset
        disabled={locked}
        data-until-read=""
        // It only locks: the forms in it say themselves what they are.
        role="presentation"
        className="m-0 flex min-w-0 flex-col gap-3 border-0 p-0"
      >
        {children}
      </fieldset>
      <div ref={setBeside} className="contents" />
    </HeldFormContext.Provider>
  )
}

/**
 * A page of settings over what it asked for: the forms as soon as there is
 * something to show, and still there where reading it anew failed, with a
 * notice and held until it worked. Until then, and where the server says no,
 * one sentence: its own, or `otherwise` where it gave none.
 */
export function AsRead<Data>({
  asked,
  otherwise,
  locked = true,
  children,
}: {
  readonly asked: UseQueryResult<Data>
  readonly otherwise: string
  /** Whether whoever is here could change anything, and is told that it has to wait. */
  readonly locked?: boolean
  readonly children: (data: Data) => ReactNode
}) {
  if (asked.data === undefined || missing(asked)) {
    return (
      <SettingsText muted>
        {!asked.isError
          ? 'Wird geladen.'
          : asked.error instanceof RequestRefused
            ? asked.error.message
            : otherwise}
      </SettingsText>
    )
  }

  return (
    <>
      <FromBefore asked={asked} locked={locked} />
      <UntilRead asked={asked}>{children(asked.data)}</UntilRead>
    </>
  )
}
