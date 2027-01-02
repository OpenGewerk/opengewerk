import {
  type AuditPart,
  type AuditTitleRule,
  type AuditVocabulary,
  structureAuditParts,
  structureAuditReferences,
  structureAuditTitles,
} from '@opengewerk/platform-domain'

import { auditCommonFields, auditTables } from './audit-labels.js'
import { permissionLabel, roleKeys, roles } from './authorization.js'

/**
 * The change log as the owner reads it in the office (#285), in the words of
 * the business: which tables are parts of a record, what a field points at,
 * where a record's name is and what a reason means. The foundation reads the
 * log and holds the rules (ADR 0010); this is what it is told, as one value,
 * `auditVocabulary`.
 */

/** The reasons of the business's own work, beside those of the foundation. */
const reasonWords: Readonly<Record<string, string>> = {
  'article.import': 'Import aus DATANORM',
  'article.import.interrupted': 'Von selbst, Import beim Neustart beendet',
  'article.prices.follow': 'Verkaufspreise nach einem geänderten Aufschlag',
  // The deletion concept (#317): a deletion, by a person or in her name by
  // the pass, and switching a kind to go by itself.
  'privacy.erase': 'Gelöscht nach dem Löschkonzept',
  'privacy.automation': 'Löschkonzept: automatisch löschen eingestellt',
  // The time accounts summed up to a new month, with nothing deleted (#1329).
  'time_account.carry': 'Zeitkonto bis zum neuen Monat zusammengefasst',
  // A request for deletion recorded, and the customer restricted on it (#845).
  'privacy.request': 'Löschanfrage erfasst',
  'privacy.restrict': 'Kunde gesperrt auf eine Löschanfrage',
  // A request for access recorded, its answer drawn and marked answered (#318).
  'privacy.access_request': 'Auskunftsanfrage erfasst',
  'privacy.access_report': 'Auskunft erstellt',
  'privacy.access_answer': 'Auskunft beantwortet',
  // What whoever leads wrote for the record of the processing (#319).
  'privacy.record': 'Verzeichnis der Verarbeitungstätigkeiten geändert',
  // A new version of the documentation of the procedures, written by the pass (#346).
  'procedures.compared': 'Verfahrensdokumentation abgeglichen',
  // What came by mail, taken in by itself (#339).
  'invoice-mailbox': 'Rechnungspostfach gelesen',
  'tax-firm': 'Durch die Kanzlei',
  // What the passes do in no name.
  'dunning.automatic': 'Von selbst, Mahnung',
  'education-leave': 'Von selbst, Antwortfrist für Bildungsurlaub vorbei',
  'payment.pending': 'Von selbst, frühere Zahlungen nachgebucht',
  'virus-scan': 'Von selbst, Fund des Virenscanners',
}

/**
 * What the log of one record takes in beside the record itself: its parts,
 * the rows the office sees and changes on the same screen. A customer with its
 * contacts, a document with its lines, an installation with its whole
 * structure, walked down level by level.
 *
 * Not everything that points at a record is a part of it. A document points
 * at its customer and is still a record of its own, with its own log; taking
 * it in would bury the three changes to an address under three hundred to
 * invoices.
 */
const auditParts: Readonly<Record<string, readonly AuditPart[]>> = {
  customers: [
    { table: 'contacts', column: 'customer_id' },
    { table: 'customer_tags', column: 'customer_id' },
    // The money it paid (#327), wherever it went.
    { table: 'payments', column: 'customer_id' },
  ],
  // A supplier with its people, its own markup (#463) and its metal prices (#462).
  suppliers: [
    { table: 'contacts', column: 'supplier_id' },
    { table: 'supplier_markups', column: 'supplier_id' },
    { table: 'supplier_metal_prices', column: 'supplier_id' },
  ],
  // An article with its prices, how its selling price is made (#463) and where
  // it comes from (#296), walked down to the purchase prices at each supplier.
  articles: [
    { table: 'article_prices', column: 'article_id' },
    { table: 'article_markups', column: 'article_id' },
    { table: 'supplier_articles', column: 'article_id' },
  ],
  // The file of a person with their working times and qualifications (#287),
  // their absences and the days of leave of each year (#288), and the state
  // they work in where it is not the business's (#1294).
  people: [
    { table: 'working_times', column: 'person_id' },
    { table: 'qualifications', column: 'person_id' },
    { table: 'replaced_certificates', column: 'person_id' },
    { table: 'absences', column: 'person_id' },
    { table: 'leave_entitlements', column: 'person_id' },
    { table: 'person_work_states', column: 'person_id' },
    { table: 'nights_away', column: 'person_id' },
    { table: 'payroll_people', column: 'person_id' },
    { table: 'overtime_payouts', column: 'person_id' },
    { table: 'time_account_carries', column: 'person_id' },
    { table: 'payroll_lines', column: 'person_id' },
  ],
  // A store with what it keeps and its bookings (#298).
  stores: [
    { table: 'store_articles', column: 'store_id' },
    { table: 'stock_movements', column: 'store_id' },
  ],
  // A selling price with what it came from (#463).
  article_prices: [{ table: 'article_price_origins', column: 'article_price_id' }],
  // What a supplier sells with its purchase prices and its metal (#462).
  supplier_articles: [
    { table: 'purchase_prices', column: 'supplier_article_id' },
    { table: 'supplier_article_metals', column: 'supplier_article_id' },
    { table: 'supplier_article_metal_scales', column: 'supplier_article_id' },
  ],
  sites: [
    { table: 'contacts', column: 'site_id' },
    // The appliances of the register (#303).
    { table: 'appliances', column: 'site_id' },
    { table: 'site_tags', column: 'site_id' },
    { table: 'site_accesses', column: 'site_id' },
    // The inspections of the state taken over there (#1293).
    { table: 'site_state_duties', column: 'site_id' },
  ],
  site_accesses: [
    { table: 'site_access_reveals', column: 'site_access_id' },
    { table: 'site_access_deliveries', column: 'site_access_id' },
  ],
  installations: [
    { table: 'distribution_boards', column: 'installation_id' },
    // The defects and complaints at an installation (#311).
    { table: 'defects', column: 'installation_id' },
    { table: 'inverters', column: 'installation_id' },
    { table: 'installation_labels', column: 'installation_id' },
  ],
  // Below a board and an inverter the parts are the foundation's (ADR 0014).
  ...structureAuditParts,
  jobs: [
    { table: 'job_notes', column: 'job_id' },
    { table: 'cash_notes', column: 'job_id' },
    { table: 'job_assignments', column: 'job_id' },
    { table: 'defects', column: 'job_id' },
    { table: 'early_start_requests', column: 'job_id' },
  ],
  // A defect with its steps (#311).
  defects: [{ table: 'defect_steps', column: 'defect_id' }],
  documents: [
    { table: 'document_lines', column: 'document_id' },
    { table: 'document_signatures', column: 'document_id' },
    { table: 'document_instruction_choices', column: 'document_id' },
    { table: 'document_sources', column: 'document_id' },
    // What of a payment went to the invoice (#327).
    { table: 'payment_allocations', column: 'document_id' },
  ],
}

/** The records the office opens the log from, with the button "Änderungen". */
const auditRecordTables = [
  'customers',
  'sites',
  'installations',
  'jobs',
  'documents',
  'articles',
  'suppliers',
  // A defect with its steps (#311); its button led into the whole log (#967).
  'defects',
] as const

/**
 * Fields that point at another record, and the table they point into. The
 * page names what they point at, so that a customer moved to another site
 * reads as two names and not as two keys.
 */
const auditReferences: Readonly<Record<string, string>> = {
  customer_id: 'customers',
  site_id: 'sites',
  installation_id: 'installations',
  appliance_id: 'appliances',
  job_id: 'jobs',
  parent_job_id: 'jobs',
  predecessor_job_id: 'jobs',
  document_id: 'documents',
  predecessor_document_id: 'documents',
  source_document_id: 'documents',
  ...structureAuditReferences,
  article_id: 'articles',
  supplier_id: 'suppliers',
  supplier_article_id: 'supplier_articles',
  article_price_id: 'article_prices',
  pv_system_id: 'installations',
  task_id: 'tasks',
  deadline_id: 'deadlines',
  corrects_entry_id: 'time_entries',
  tag_id: 'tags',
  site_access_id: 'site_accesses',
  import_id: 'article_imports',
  person_id: 'people',
  own_kind_id: 'qualification_kinds',
  defect_id: 'defects',
  acceptance_record_id: 'form_records',
}

/** Fields that hold the id of a person, beside those of the foundation. */
const auditPersonFields: readonly string[] = [
  'assignee_user_id',
  'created_by',
  'issued_by',
  'requested_by',
]

/**
 * The tables whose rows are best named by their person: somebody put on a job,
 * a consent. A membership, a stretch of work in the business and an occasion
 * switched off for push the foundation names the same way.
 */
const auditPersonTables: readonly string[] = [
  'job_assignments',
  'location_consents',
  // Who goes to an appointment (#290), by the person.
  'appointment_people',
  // The calendar of a person (#291), by the person.
  'calendar_feeds',
]

/**
 * Where a record's name is, field by field until one has a value. A document
 * is its number once it has one and its subject before, a job the other way
 * round, because the office says "Störung Treppenhauslicht" and not the number.
 */
const titleFieldsByTable: Readonly<Record<string, readonly string[]>> = {
  documents: ['number', 'subject'],
  jobs: ['designation', 'number'],
  document_lines: ['designation', 'description'],
  // A label is told apart by its code, the one thing it says (#308).
  installation_labels: ['code'],
  // A handover of the papers of a PV system by its day (#305).
  pv_handovers: ['handed_over_on'],
  // A note or a call at a customer (#313): when it was.
  communications: ['happened_at'],
  // An offer the customer turned down (#841): the day it was.
  offer_declines: ['declined_on'],
  // A line of the protocol of the deletion concept, by what went (#317).
  erasures: ['label'],
  // A kind that goes by itself, by its kind (#317).
  erasure_automations: ['kind'],
  // A request for deletion, by the day it came in (#845).
  erasure_requests: ['received_on'],
  // A request for access, by the day it came in (#318).
  access_requests: ['received_on'],
  // An inspection of a state taken over at a site, by its place in the law (#1293).
  site_state_duties: ['source'],
  // The record of the processing by whom it names as responsible, and an
  // activity of it by its title (#319).
  processing_record_settings: ['controller', 'officer'],
  processing_record_activities: ['activity'],
  // An article by what it is called, a price by the day it begins, and what a
  // supplier sells by the supplier, which the page names (#296).
  articles: ['designation', 'number'],
  article_prices: ['valid_from'],
  purchase_prices: ['valid_from'],
  supplier_articles: ['supplier_id'],
  // A list price like a purchase price; an import of DATANORM by the supplier
  // it came from, which the page names (#297).
  list_prices: ['valid_from'],
  // A markup by its percentage (#463); a fixed price has none and is the label alone.
  supplier_markups: ['basis_points'],
  article_price_origins: ['basis_points'],
  selling_price_runs: ['from_day'],
  article_markups: ['basis_points'],
  // A metal by its name, its price by the day it begins (#462), and a line of
  // a surcharge table by the metal price it begins at (#798).
  supplier_article_metals: ['metal'],
  supplier_article_metal_scales: ['metal', 'from_euros'],
  supplier_metal_prices: ['metal', 'valid_from'],
  article_imports: ['supplier_id'],
  // A person by their name, a working time by the day it begins, a
  // qualification by its kind and an own kind by its label (#287).
  people: ['name'],
  working_times: ['valid_from'],
  qualifications: ['kind_key', 'own_kind_id'],
  qualification_kinds: ['label'],
  // An absence by its first day, the leave of a year by the year, the holidays by the state (#288).
  absences: ['first_day'],
  leave_entitlements: ['year'],
  holiday_settings: ['state'],
  person_work_states: ['state'],
  // A night away by its day (#347).
  nights_away: ['night_of'],
  // A question about a document and what was written to it (#326), by their text.
  inquiries: ['body'],
  inquiry_answers: ['body'],
  // A tax audit (#345), by its days.
  tax_audits: ['from_day', 'until_day'],
  // The documentation of the procedures (#346), each version by its number.
  procedure_versions: ['number'],
  procedure_notes: ['paper', 'controls', 'outside', 'operation'],
  // What goes to the payroll (#348), each by its month.
  payroll_settings: ['program'],
  payroll_people: ['personnel_number'],
  overtime_payouts: ['month'],
  // Where a time account stood before records of it went (#1329).
  time_account_carries: ['through_day'],
  payroll_exports: ['month'],
  payroll_lines: ['for_month', 'kind'],
  // The bank (#333): an account by its name, a transaction by its day and amount.
  bank_accounts: ['name'],
  bank_statements: ['file_name'],
  bank_transactions: ['booked_on', 'amount_cents'],
  bank_links: ['amount_cents'],
  bank_rules: ['contains'],
  // The access to a bank by the name of the bank (#1461).
  bank_accesses: ['bank_name'],
  // A store by its name, what it keeps by the article, a booking by its kind (#298).
  stores: ['name'],
  store_articles: ['article_id'],
  stock_movements: ['kind'],
  // An appointment by when it begins, as the board shows it (#290).
  appointments: ['starts_at'],
  // Hours are told apart by when they began; whose they are the list says anyway.
  time_entries: ['started_at'],
  letterheads: ['company_name'],
  // The chart by its name, an own account by its number and name (#320).
  chart_choices: ['chart'],
  own_accounts: ['number', 'name'],
  // A booking by its year and number, a line by its account, a month by itself (#321).
  journal_entries: ['year', 'number'],
  journal_lines: ['account'],
  journal_periods: ['year', 'month'],
  vat_returns: ['year', 'month'],
  instructions: ['title', 'template'],
  form_definitions: ['key'],
  form_records: ['definition_key'],
  appliances: ['designation'],
  document_signatures: ['signer_name'],
  job_notes: ['text'],
  // The cash book of #336: a note by its amount, a line by its number.
  cash_notes: ['amount_cents'],
  cash_entries: ['number'],
  // An invoice somebody else wrote (#337), by who and its number.
  received_invoices: ['seller_name', 'number'],
  // The mailbox invoices come to (#339) by its login, a file of a mail by its name.
  invoice_mailboxes: ['username'],
  mailbox_files: ['file_name'],
  mailbox_mails: ['mail_checksum'],
  tax_firms: ['name'],
  // What the business owes (#338): the invoice by its number, a part by its
  // account, a payment by its day.
  incoming_invoices: ['number'],
  incoming_invoice_positions: ['account'],
  incoming_payments: ['paid_on', 'amount_cents'],
  // A defect by what is wrong, a step by the step (#311).
  defects: ['description'],
  defect_steps: ['step'],
  // Signed at the door, by whoever signed (#292).
  early_start_requests: ['signer_name'],
  // A time of the on-call plan by when it begins (#293).
  on_call_shifts: ['starts_at'],
  payments: ['received_on'],
  payment_allocations: ['allocated_on'],
  // The Mahnwesen (#328): a hold by its reason, a reminder by its level.
  customer_dunning: ['mode'],
  dunning_holds: ['reason'],
  dunning_notices: ['level_name'],
  dunning_notice_invoices: ['invoice_id'],
  document_files: ['purpose'],
  document_instruction_choices: ['variant'],
  // Rows with nothing of their own to be called by are named after what they belong to.
  document_snapshots: ['document_id'],
  document_sources: ['source_document_id'],
  // A tag on a customer or a site is called by the tag, which the page names.
  customer_tags: ['tag_id'],
  site_tags: ['tag_id'],
  // The showing of an access and its way onto a device are called by the
  // access, which the page names.
  site_access_reveals: ['site_access_id'],
  site_access_deliveries: ['site_access_id'],
}

/**
 * Where a record's name is: by its fields, or by its person. A contact is
 * named by both its names, which the foundation says for its table.
 */
const auditTitles: Readonly<Record<string, AuditTitleRule>> = {
  ...structureAuditTitles,
  ...titleFieldsByTable,
  ...Object.fromEntries(auditPersonTables.map((table) => [table, ['user_id']])),
}

/** The change log of the business, as the foundation is told it (ADR 0010). */
export const auditVocabulary: AuditVocabulary = {
  tables: auditTables,
  commonFields: auditCommonFields,
  // The outbox, the deadlines, the contacts and the files with their versions
  // are the foundation's tables (#23, opengewerk-haustechnik#24, #85 and #97);
  // the columns for what a message or a deadline of this application is
  // about, and for what a contact or a file hangs on, are this application's
  // own.
  ownFields: {
    attachments: {
      customer_id: 'Kunde',
      site_id: 'Objekt',
      installation_id: 'Anlage',
      appliance_id: 'Gerät',
      job_id: 'Auftrag',
      defect_id: 'Mangel',
    },
    contacts: {
      customer_id: 'Kunde',
      site_id: 'Objekt',
      supplier_id: 'Lieferant',
    },
    mail_outbox: {
      task_id: 'Aufgabe',
      document_id: 'Beleg',
      attachment: 'Anhang',
      deadline_id: 'Frist',
      // The instructions of a service call and the request signed at the door (#292).
      job_id: 'Auftrag',
      early_start_request_id: 'Verlangen auf vorzeitigen Beginn',
      // The appointment a confirmation is about (#315).
      appointment_id: 'Termin',
    },
    deadlines: {
      document_id: 'Beleg',
      installation_id: 'Anlage',
      customer_id: 'Kunde',
      site_id: 'Objekt',
      job_id: 'Auftrag',
      task_id: 'Aufgabe',
    },
  },
  foundation: {
    tenant: 'Betrieb',
    tenantParameter: 'Einstellung des Betriebs',
    leads: 'Führt den Betrieb',
    operator: 'Betreiber',
    reasons: {
      'session.switch': 'Wechsel in einen anderen Betrieb',
      'operator.appoint': 'Betreiber benennen',
      'operator.remove': 'Betreiber entfernen',
      'operator.cli': 'Betreiber über die Kommandozeile',
      'instance.tenant': 'Betrieb für andere anlegen',
      'tenant.cli': 'Betrieb über die Kommandozeile',
    },
  },
  // What a calendar is recognised by: a hash, which opens nothing, and
  // still nothing to spell out to everybody who reads the log (#291). And the
  // login at the bank with the number the bank gave this installation (#1461).
  secretFields: {
    calendar_feeds: ['token_hash'],
    tax_firms: ['invitation_hash'],
    bank_accesses: ['login', 'system_id'],
  },
  parts: auditParts,
  records: auditRecordTables,
  references: auditReferences,
  personFields: auditPersonFields,
  titles: auditTitles,
  // What a file keeps of a day, a month or a kind is told apart by whose it is (#1382).
  standsAt: Object.fromEntries(
    (auditParts['people'] ?? []).map(({ table, column }) => [table, [column]]),
  ),
  reasons: reasonWords,
  rights: permissionLabel,
  roles: Object.fromEntries(roleKeys.map((key) => [key, roles[key].label])),
}
