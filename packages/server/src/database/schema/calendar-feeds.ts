import { calendarFeedsSchema } from '@opengewerk/platform-server'

/**
 * The calendar of a person (#291, Feature-Gliederung 4.3): the address their
 * own calendar subscribes to, read only. The table is the building block of
 * the foundation (`calendarFeedsSchema`), under the names it had here since
 * 0112, so that the move took no migration.
 */
export const calendarFeeds = calendarFeedsSchema()
