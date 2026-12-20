import { reportPreview } from '@opengewerk/domain'
import { NoteBox } from '@opengewerk/platform-web/office'
import { Info } from 'lucide-react'

/** What stands above the figures of a report out of the journal, until a tax adviser has looked it over (#323). */
export function ReportPreview() {
  return reportPreview === null ? null : (
    <NoteBox tone="waiting" icon={Info}>
      <strong>{`${reportPreview.label}:`}</strong> {reportPreview.note}
    </NoteBox>
  )
}
