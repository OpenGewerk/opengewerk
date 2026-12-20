/** An amount as a table program in German reads it, without a sign for the euro. */
export const inCsv = (cents: number): string => (cents / 100).toFixed(2).replace('.', ',')

/** Rows as a CSV file, the way a table program in German opens it. */
export function csvFile(rows: readonly (readonly string[])[]): Blob {
  const text = rows
    .map((row) => row.map((cell) => `"${cell.replaceAll('"', '""')}"`).join(';'))
    .join('\r\n')

  // The mark in front tells a table program that the umlauts are UTF-8.
  return new Blob([String.fromCharCode(0xfeff), text, '\r\n'], { type: 'text/csv;charset=utf-8' })
}
