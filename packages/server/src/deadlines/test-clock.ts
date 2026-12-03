import { berlinClock, type IsoDate } from '@opengewerk/domain'

/**
 * A moment of a day in Berlin in the late morning, after the minute from
 * which the deadline engine reminds (`morningMinute`, six o'clock). A test
 * that ran its deadlines on the clock of the moment reminded of nothing
 * between midnight and six (opengewerk#1182). Today by default; a file that
 * keeps its day passes it, so that the run and the data share one day.
 */
export function inTheMorningOf(day: IsoDate | string = berlinClock(new Date()).day): Date {
  return new Date(`${day}T10:00:00Z`)
}
