/** The largest figure a column of the database holds, a signed 32 bit integer. */
export const largestStored = 2_147_483_647

/** The smallest one: there is one more below zero than above. */
const smallestStored = -2_147_483_648

/**
 * A number the way somebody in Germany types it, scaled to whole units of a
 * given size: thousandths for a quantity, cents for a price. Null when it is
 * not a number, has more places than the unit holds, or does not fit.
 *
 * A comma is the decimal separator, and then every dot is a thousands
 * separator: "1.234,5" is one thousand two hundred and thirty-four and a
 * half. Without a comma a single dot is read as a decimal point unless
 * exactly three digits follow it, because "2.5" is a slip on an English
 * keyboard and "1.234" is how a thousand is written here. "0.096" is that
 * slip as well: no thousand begins with a zero. Dots that part anything but
 * groups of three, as in "1.2.3" or "12.34,5", are none of ours: what was
 * meant is anybody's guess, and a wrong guess is a factor of ten or more.
 *
 * Not `parseFloat`. It stops at the first character it does not know and
 * reads "1.234,56" as 1.234, which on an invoice is a price off by a factor
 * of a thousand.
 */
export function scaledNumber(input: string, places: number): number | null {
  // Spaces go, the no-break space a copied amount often carries among them,
  // which `\s` covers in JavaScript. So does a euro sign typed along.
  const compact = input.replaceAll(/[\s€]/g, '')

  if (!/^[+-]?[\d.,]+$/.test(compact) || (compact.match(/,/g)?.length ?? 0) > 1) {
    return null
  }

  const sign = compact.startsWith('-') ? -1 : 1
  const digits = compact.replace(/^[+-]/, '')
  const slip = /^\d*\.\d*$/.test(digits) && (/^0*\./.test(digits) || !/\.\d{3}$/.test(digits))
  const [front = '', fraction = ''] = digits.split(slip ? '.' : ',')

  if (!/^(\d*|[1-9]\d{0,2}(\.\d{3})+)$/.test(front) || fraction.includes('.')) {
    return null
  }

  const whole = front.replaceAll('.', '')

  if ((whole === '' && fraction === '') || fraction.length > places) {
    return null
  }

  const scaled = sign * (Number(whole || '0') * 10 ** places + Number(fraction.padEnd(places, '0')))

  if (!Number.isSafeInteger(scaled) || scaled > largestStored || scaled < smallestStored) {
    return null
  }

  // "-0" is zero, and a zero that prints with a minus sign is a question.
  return scaled === 0 ? 0 : scaled
}
