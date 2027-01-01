import { auditVocabulary } from '@opengewerk/domain'
import { fileURLToPath } from 'node:url'

import {
  auditReasonGaps,
  auditReasonsIn,
  auditVocabularyGaps,
} from '@opengewerk/platform-server/testing'
import type { Pool } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { applyMigrations, connect, resetSchema } from '../database/test-database.js'

/**
 * The words of the change log against the database (#285). The owner reads
 * "Kunde, Straße" and never `customers.street`: every table the audit trigger
 * watches has a name, every column of it has one, and the rules that walk the
 * log only name columns that exist. The foundation asks the catalogue
 * (ADR 0010); a new column without a German name fails here instead of
 * showing up as a column name in front of the owner.
 */

let admin: Pool

beforeAll(async () => {
  admin = await connect()
  await resetSchema(admin)
  await applyMigrations()
})

afterAll(async () => {
  await admin.end()
})

describe('the words of the change log', () => {
  it('name every table and column the triggers watch, through columns that exist', async () => {
    expect(await auditVocabularyGaps(admin, auditVocabulary)).toEqual([])
  })

  it('name every reason a transaction is given, those of the foundation as well (#1519)', () => {
    const sources = ['..', '../../../platform/server/src'].map((folder) =>
      fileURLToPath(new URL(folder, import.meta.url)),
    )

    // Found in an object, as a constant, in short and as one of two.
    expect(auditReasonsIn(sources)).toEqual(
      expect.arrayContaining([
        'education-leave',
        // Beside a value set into a text.
        'incoming_invoice.write',
        'unfiled',
        'privacy.restrict',
        'membership',
        'payment.pending',
        'account.own',
        'account.address',
        // Beside a part that is there on a condition.
        'session.expire',
        // Handed on as an argument, and in an object that says nobody.
        'instance.signing',
        'password.reset',
        'session.revoke',
      ]),
    )
    // A subscribed calendar is read and nothing is written.
    expect(auditReasonGaps(auditVocabulary, sources, ['calendar'])).toEqual([])
  })
})
