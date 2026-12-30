import type {
  ColumnMapping,
  ImportKind,
  PlannedRow,
  TableFile,
  TableSheet,
} from '@opengewerk/domain'
import { readTableFile, sendTable } from '@opengewerk/platform-web/office'
import { type RequestedFile, requestFile } from '@opengewerk/platform-web/sync'

/** Master data from a table and into one (#349). */

export type TableFormat = 'xlsx' | 'csv'

export interface ImportChoice {
  readonly kind: ImportKind
  readonly sheet: TableSheet
  readonly mapping: ColumnMapping
}

export type ShownRow = Pick<PlannedRow, 'line' | 'name' | 'state' | 'reason' | 'mayStill'>

const types: Readonly<Record<TableFormat, string>> = {
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  csv: 'text/csv',
}

export function readImportFile(file: File): Promise<TableFile> {
  return readTableFile('/data-import/file', file)
}

/** What every row would become; nothing is written. */
export function planDataImport(choice: ImportChoice): Promise<readonly ShownRow[]> {
  return sendTable('/data-import/plan', choice)
}

/** Writes the new rows and the doubles named by their line, all of them or none. */
export function takeDataImport(
  choice: ImportChoice & { readonly still: readonly number[] },
): Promise<{ readonly taken: number; readonly left: number }> {
  return sendTable('/data-import', choice)
}

export function dataExport(kind: ImportKind, format: TableFormat): Promise<RequestedFile> {
  return requestFile(`/data-export/${kind}?format=${format}`, types[format])
}
