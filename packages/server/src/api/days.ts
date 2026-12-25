import { BadRequestException } from '@nestjs/common'

import { recordDayProblem, type WithDays } from '../database/record-days.js'

/** Refuses a day the calendar does not have, before the database does (#1363). */
export function requireDays(entity: WithDays, values: Readonly<Record<string, unknown>>): void {
  const problem = recordDayProblem(entity, values)

  if (problem !== null) {
    throw new BadRequestException(problem)
  }
}
