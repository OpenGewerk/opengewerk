import type { Permission } from '@opengewerk/domain'

/**
 * The right the ordinary routes ask to read an entity, for the entities a
 * device holds of a subject. A pull asked for `sync.read` alone, so a role
 * a business put together with the sync and without, say, `document.read`
 * was handed the documents the document routes refuse it. Whoever lacks the
 * right gets none of the rows, and the answer names the entity as narrowed to
 * none, so that a device that held them drops them.
 *
 * The contacts are not here either: those of a supplier are read with the
 * right on the suppliers, the others with the one on the customers, as at
 * their routes (opengewerk#883), row by row (`contactsOf` in the scope).
 *
 * Not here: the working time, which everybody holds of their own (`time.read`
 * decides over the others, in the scope of the sync), the reveals of a code, which are each
 * person's own, the stores with their stock, which every device holds for the
 * vehicles (#298), and the forms and tags a site fills in and shows.
 */
export const readRights: Readonly<Record<string, Permission>> = {
  customers: 'customer.read',
  customer_tags: 'customer.read',
  suppliers: 'supplier.read',
  sites: 'site.read',
  site_tags: 'site.read',
  site_accesses: 'site.read',
  site_state_duties: 'site.read',
  installations: 'installation.read',
  appliances: 'installation.read',
  distribution_boards: 'installation.read',
  board_sections: 'installation.read',
  circuits: 'installation.read',
  equipment: 'installation.read',
  inverters: 'installation.read',
  pv_strings: 'installation.read',
  pv_modules: 'installation.read',
  installation_labels: 'installation.read',
  form_records: 'installation.read',
  jobs: 'job.read',
  job_notes: 'job.read',
  cash_notes: 'job.read',
  defects: 'job.read',
  defect_steps: 'job.read',
  early_start_requests: 'job.read',
  job_assignments: 'job.read',
  on_call_shifts: 'job.read',
  appointments: 'job.read',
  appointment_people: 'job.read',
  documents: 'document.read',
  document_lines: 'document.read',
  document_signatures: 'document.read',
  document_sources: 'document.read',
  tasks: 'task.read',
  attachments: 'attachment.read',
  attachment_versions: 'attachment.read',
  articles: 'article.read',
  article_prices: 'article.read',
}
