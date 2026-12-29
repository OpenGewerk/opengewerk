/**
 * Whether somebody is at this page (opengewerk#1460).
 *
 * An open page asks by itself what others have changed, and none of that is a
 * use of the session: the server renews it only for requests of a page
 * somebody touched a short while ago (`unattendedHeader`).
 */

/** How long after the last touch somebody still counts as being at the page, in milliseconds. */
export const attendedFor = 5 * 60_000

/** When somebody last touched the page, or null where nobody watches for it. */
let touchedAt: number | null = null

const touches = ['pointerdown', 'keydown', 'wheel', 'touchstart'] as const

/** Whether somebody touched the page a short while ago. A page nobody watches counts as attended. */
export function isAttended(): boolean {
  return touchedAt === null || Date.now() - touchedAt < attendedFor
}

/**
 * Watches from here on whether somebody touches the page; opening it counts.
 * A moved pointer does not, since a mouse on a shaking desk moves as well.
 * Returns the way to stop.
 */
export function watchAttendance(): () => void {
  const touched = () => {
    touchedAt = Date.now()
  }

  touched()

  for (const name of touches) {
    globalThis.addEventListener(name, touched, { capture: true, passive: true })
  }

  return () => {
    for (const name of touches) {
      globalThis.removeEventListener(name, touched, { capture: true })
    }

    touchedAt = null
  }
}
