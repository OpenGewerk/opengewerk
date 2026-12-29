/**
 * Numbers and dates the way they are written in Germany, and nowhere else in
 * an application.
 *
 * The formatters are built once. `Intl.NumberFormat` is expensive to
 * construct and cheap to use, and a table of four hundred rows builds one per
 * cell if the call sits inside the render.
 *
 * The locale is fixed rather than taken from the browser. An amount is part of
 * something that has to look the same to the person who wrote it and to
 * whoever reads it later, and a browser set to English would quietly move the
 * decimal separator in it.
 */
import { scaledNumber } from '@opengewerk/platform-domain'

export { largestStored, scaledNumber } from '@opengewerk/platform-domain'

const money = new Intl.NumberFormat('de-DE', {
  style: 'currency',
  currency: 'EUR',
  minimumFractionDigits: 2,
})

const quantity = new Intl.NumberFormat('de-DE', {
  minimumFractionDigits: 0,
  maximumFractionDigits: 3,
})

// A moment is shown as the day it was in Germany, the day `today()` counts;
// a day as the records keep it is shown as it is written (see `date`).
const day = new Intl.DateTimeFormat('de-DE', { dateStyle: 'medium', timeZone: 'Europe/Berlin' })
const calendarDay = new Intl.DateTimeFormat('de-DE', { dateStyle: 'medium', timeZone: 'UTC' })
const dayAndTime = new Intl.DateTimeFormat('de-DE', { dateStyle: 'medium', timeStyle: 'short' })
const timeOfDay = new Intl.DateTimeFormat('de-DE', { timeStyle: 'short' })

const percentages = new Intl.NumberFormat('de-DE', { maximumFractionDigits: 2 })

const sizes = new Intl.NumberFormat('de-DE', { maximumFractionDigits: 1 })

/** A rate in basis points the way the printed document writes it: "19 %". */
export function percent(basisPoints: number): string {
  return `${percentages.format(basisPoints / 100)} %`
}

/** Cents into euros. The storage is integral, the display is not. */
export function euros(cents: number): string {
  return money.format(cents / 100)
}

/**
 * The size of a file the way somebody reads it: "340 kB", "1,2 MB". In
 * thousands and not in powers of two, like the limit it is measured against.
 */
export function fileSize(bytes: number): string {
  if (bytes < 1_000) {
    return `${String(bytes)} Byte`
  }

  if (bytes < 1_000_000) {
    return `${sizes.format(Math.round(bytes / 1_000))} kB`
  }

  // What a tenant keeps in the store goes past a thousand megabytes (B9).
  return bytes < 1_000_000_000
    ? `${sizes.format(bytes / 1_000_000)} MB`
    : `${sizes.format(bytes / 1_000_000_000)} GB`
}

/** Thousandths into a countable amount, as `quantityMilli` holds them. */
export function amount(milli: number): string {
  return quantity.format(milli / 1000)
}

export function date(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0) {
    return ''
  }

  // "2026-09-25" is a day and not a moment. Read as midnight in UTC and shown
  // in the time zone of the device, it was the 24th on every device west of
  // Greenwich, the office's protocol said so beside the right day in its own
  // field (#219).
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const at = new Date(`${value}T00:00:00Z`)

    return Number.isNaN(at.getTime()) ? '' : calendarDay.format(at)
  }

  const at = new Date(value)

  return Number.isNaN(at.getTime()) ? '' : day.format(at)
}

/** The time of day of a moment, "17:10", in the time zone of the device. */
export function clockTime(value: Date): string {
  return Number.isNaN(value.getTime()) ? '' : timeOfDay.format(value)
}

export function moment(value: Date | string | null): string {
  if (value === null) {
    return ''
  }

  const at = typeof value === 'string' ? new Date(value) : value

  return Number.isNaN(at.getTime()) ? '' : dayAndTime.format(at)
}

/**
 * How long ago something happened, in words.
 *
 * Used by the sync bar, where the exact second is noise and "vor einer
 * Minute" is the answer to the question somebody actually has.
 */
export function sinceThen(then: Date | null, now: Date = new Date()): string {
  if (!then) {
    return 'noch nie'
  }

  const seconds = Math.max(0, Math.round((now.getTime() - then.getTime()) / 1000))

  if (seconds < 60) {
    return 'gerade eben'
  }

  const minutes = Math.round(seconds / 60)

  if (minutes < 60) {
    return `vor ${String(minutes)} Minute${minutes === 1 ? '' : 'n'}`
  }

  const hours = Math.round(minutes / 60)

  if (hours < 24) {
    return `vor ${String(hours)} Stunde${hours === 1 ? '' : 'n'}`
  }

  return `am ${day.format(then)}`
}

const twoPlaces = new Intl.NumberFormat('de-DE', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
})

/** Cents as a figure to edit: no currency sign, two places, the way it is typed. */
export function centsAsInput(cents: number): string {
  return twoPlaces.format(cents / 100)
}

/** A quantity as typed, in thousandths. */
export function parseQuantity(input: string): number | null {
  return scaledNumber(input, 3)
}

/** An amount in euros as typed, in cents. */
export function parseEuros(input: string): number | null {
  return scaledNumber(input, 2)
}

/**
 * Today, in the time zone of the tenants this is written for. Not the
 * browser's clock read as UTC: shortly after midnight that is still
 * yesterday, and a document dated yesterday is a different document.
 */
export function today(now: Date = new Date()): string {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Berlin' }).format(now)
}
