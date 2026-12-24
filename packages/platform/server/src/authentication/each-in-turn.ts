/**
 * Runs these one after the other. One that fails does not keep the rest from
 * their turn: in a job that comes back, the same one would stop every pass at
 * the same place. It throws once all of them had theirs.
 */
export async function eachInTurn(turns: readonly (() => Promise<unknown>)[]): Promise<void> {
  const failures: unknown[] = []

  for (const turn of turns) {
    try {
      await turn()
    } catch (error) {
      failures.push(error)
    }
  }

  if (failures.length > 0) {
    throw failures.length === 1 ? failures[0] : new AggregateError(failures)
  }
}
