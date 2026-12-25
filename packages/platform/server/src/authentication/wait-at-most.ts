/**
 * How long a person waits for the log of a tenant, in milliseconds. Whoever
 * saves something large there holds it for as long as that takes, and a
 * statement gives up only after minutes (`poolLimits`).
 */
export const longestWait = 5_000

/**
 * Waits for work that goes on by itself, but no longer than `longestWait`: for
 * what follows once the answer is certain, as the end of a stretch of work once
 * the session is elsewhere. The work catches what goes wrong in it, since
 * nobody listens any more by then.
 */
export async function waitAtMost(work: Promise<void>): Promise<void> {
  let timer: NodeJS.Timeout | undefined
  const enough = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, longestWait)
  })

  await Promise.race([work, enough]).finally(() => {
    clearTimeout(timer)
  })
}
