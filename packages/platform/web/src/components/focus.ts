/** Whether a field or a button takes no focus, by itself or with the form around it. */
export function isLocked(element: HTMLElement): boolean {
  let set = element.closest('fieldset[disabled]')

  while (set !== null) {
    // What stands in the title of a locked form stays open.
    const title = [...set.children].find((child) => child.tagName === 'LEGEND')

    if (title?.contains(element) !== true) {
      return true
    }

    set = set.parentElement?.closest('fieldset[disabled]') ?? null
  }

  return element.matches(':disabled')
}

/** What a control is called for a person: by its label, and a button by its text. */
function nameOf(control: HTMLElement): string | null {
  const labels = 'labels' in control ? (control as HTMLInputElement).labels : null

  return control.getAttribute('aria-label') ?? labels?.[0]?.textContent ?? control.textContent
}

/**
 * The way back to a field, also where its form was drawn anew with what was
 * read: the same control goes by the same name there, at the same place among
 * those that share it, as long as there are as many of them as before: with the
 * form gone, the next one there would be that of another. A button that said what
 * it was doing goes by another name by then, and is told by its place alone, on a
 * page with as many of its kind as before. What stood there already belongs to
 * something else, wherever it moved to.
 */
export function wayTo(field: HTMLElement): () => HTMLElement | null {
  const name = nameOf(field)
  const all = () =>
    [...document.querySelectorAll<HTMLElement>(field.tagName)].filter(
      // Not that of the notice, which is gone by then.
      (each) => each.closest('[role="status"]') === null,
    )
  const alike = () => all().filter((each) => nameOf(each) === name)
  const [sharing, place] = [alike().length, alike().indexOf(field)]
  const before = all()
  const at = before.indexOf(field)

  return () => {
    if (field.isConnected) {
      return field
    }

    const [now, named] = [all(), alike()]

    const found =
      named.length === sharing ? named[place] : now.length === before.length ? now[at] : undefined

    return found === undefined || before.includes(found) ? null : found
  }
}

/**
 * Puts the focus back where it was, as soon as that takes one again: a form
 * that saves stays locked a moment longer than the notice stands. Not once
 * somebody has gone anywhere else, or clicked past it. The answer stops the
 * waiting.
 */
export function giveBack(find: () => HTMLElement | null): (() => void) | undefined {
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
