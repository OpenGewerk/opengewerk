import { referenceChecks } from '@opengewerk/platform-server'

// The check is the foundation's (ADR 0010): it reads the references of a table
// off its foreign keys. What it cannot read off a schema is in this file, the
// two lists of this application and the words of its sentence.
//
// Three keys fall outside the check on purpose. The person of a task points
// at the membership by user and not by id, and `assigneeRefusal` asks the
// question that goes with it, whether that person may still be given work. The
// key from a circuit to its section pairs the section with the board and
// carries no tenant; the board's own key holds the business, and the section's
// check lives with the structure. A version of an attachment names its file by
// hash, which a device knows before any row exists, and `versionFileRefusal`
// asks whether the upload arrived.

/**
 * The references that may name a record marked as deleted, per table. A
 * showing of a value, written on a device without a network, has to arrive
 * even when the office deleted the access before the next exchange: the
 * showing happened, and its record is what was promised (Greptile on #445).
 * The key holds, since a deleted row stays.
 */
const mayNameDeleted: Readonly<Record<string, readonly string[]>> = {
  site_access_reveals: ['siteAccessId'],
}

/**
 * The references that may name a record out of the sight of whoever writes,
 * per table, in the sync (GHSA-2g8f-93q4-fqj4), in a record being made and in
 * a change. Every other one has to name a record the device of the person is
 * given, or one the same transmission made.
 *
 * The same showing of a value has to arrive when the job of the site was
 * closed or the person taken off it before the next exchange: the device held
 * the value then, and that it was shown is what the record keeps. An article
 * is found in the whole catalogue at the route, with a network (#296): a
 * device holds only the frequent ones, for room and not for a right.
 */
const mayNameOutOfSight: Readonly<Record<string, readonly string[]>> = {
  site_access_reveals: ['siteAccessId'],
  document_lines: ['articleId'],
}

/**
 * The references that may name a record out of sight only in a record being
 * made; a change never moves a record to one out of sight. A draft is made for
 * a customer and a site of the business, which whoever writes it reads with
 * their right. A job is made for any customer of the business by whoever may
 * make one at the route (`job.write`); a job taken on call (#293) names a
 * customer the device holds, which its screen offers, or one made with it.
 * What hangs under them then names the job or the document the person made,
 * which their device holds.
 */
const mayNameOutOfSightWhenMade: Readonly<Record<string, readonly string[]>> = {
  jobs: ['customerId'],
  documents: ['customerId', 'siteId'],
}

/** The same without the customer of a job, for whoever makes one on call alone. */
const mayNameOutOfSightWhenMadeOnCall: Readonly<Record<string, readonly string[]>> = {
  documents: ['customerId', 'siteId'],
}

/** What a record of each table is called in a sentence, with its article. */
const called: Readonly<Record<string, string>> = {
  customers: 'Den Kunden',
  sites: 'Das Objekt',
  installations: 'Die Anlage',
  appliances: 'Das Gerät',
  jobs: 'Den Auftrag',
  documents: 'Den Beleg',
  files: 'Die Datei',
  attachments: 'Die Datei',
  invitations: 'Die Einladung',
  tasks: 'Die Aufgabe',
  inverters: 'Den Wechselrichter',
  pv_strings: 'Den String',
  distribution_boards: 'Den Verteiler',
  board_sections: 'Das Feld',
  circuits: 'Den Stromkreis',
  suppliers: 'Den Lieferanten',
  articles: 'Den Artikel',
  supplier_articles: 'Den Lieferanten des Artikels',
  grid_operators: 'Den Netzbetreiber',
}

/**
 * `missingReference`: the first reference among some values that names no
 * record of this business, or null when every one of them does.
 *
 * `missingReferenceText`: the sentence a route refuses it with, "Den Kunden
 * aus customerId gibt es in diesem Betrieb nicht."
 */
export const { missingReference, missingReferenceText } = referenceChecks({
  mayNameDeleted,
  mayNameOutOfSight,
  mayNameOutOfSightWhenMade,
  called,
  within: 'in diesem Betrieb',
})

/**
 * `missingReference` for a device whose person may make a job on call and not
 * at the route: the customer of the job has to be one in sight
 * (GHSA-2g8f-93q4-fqj4).
 */
export const { missingReference: missingReferenceOnCall } = referenceChecks({
  mayNameDeleted,
  mayNameOutOfSight,
  mayNameOutOfSightWhenMade: mayNameOutOfSightWhenMadeOnCall,
  called,
  within: 'in diesem Betrieb',
})
