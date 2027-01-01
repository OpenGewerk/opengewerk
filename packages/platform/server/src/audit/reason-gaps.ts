import { readFileSync } from 'node:fs'
import { basename } from 'node:path'

import { applicationRoleName, auditWay, type AuditVocabulary } from '@opengewerk/platform-domain'

import { code, codeFiles } from '../source-code.js'

/** `{ tenantId, ..., reason: ... }` or `{ ...identity, reason }`: who a transaction acts for, and why. */
const acting = /\{[^{}]*\breason\b[^{}]*\}/g
const given = /\breason:([^,}]*)/

/**
 * The reasons the code under some folders hands to a transaction as text of
 * its own, each once. The right of a route is not among them: it comes with
 * the identity, and the vocabulary names every right. Nor is one a function is
 * handed as an argument of its own: it is not seen beside who acts.
 */
export function auditReasonsIn(sourceFolders: readonly string[]): string[] {
  // The kits of the tests act as well, and no log of a tenant shows it.
  const texts = sourceFolders
    .flatMap(codeFiles)
    .filter((path) => !/^(?:probe|test)-/.test(basename(path)))
    // A value set into a text has braces of its own.
    .map((path) => code(readFileSync(path, 'utf8')).replace(/\$\{[^{}]*\}/g, ''))
  const constants = new Map<string, string[]>()

  for (const text of texts) {
    for (const [, name = '', value = ''] of text.matchAll(/\bconst (\w+)(?:: \w+)? = '([^']+)'/g)) {
      constants.set(name, [...(constants.get(name) ?? []), value])
    }
  }

  const reasons = texts.flatMap((text) =>
    [...text.matchAll(acting)].flatMap(([actor]) => {
      // A conflict of the sync has a reason too, and acts for nobody.
      if (!/\btenantId\b|\.\.\./.test(actor) || /\b(?:kind|fields):/.test(actor)) {
        return []
      }

      const value = given.exec(actor)?.[1] ?? 'reason'
      // Not the name of a field that is read, or of a column.
      const quoted = [...value.matchAll(/(?<![[(])'([^']+)'/g)].map((match) => match[1] ?? '')

      return quoted.length > 0 ? quoted : (constants.get(value.trim()) ?? [])
    }),
  )

  return [...new Set(reasons)].sort()
}

/**
 * The reasons the code writes that the change log of an application shows as
 * they stand in the code, because nobody gave them words (opengewerk#1519).
 * `readOnly` are those of transactions that change nothing and reach no log.
 *
 * It reads the source: a pass that runs once a year leaves its reason in the
 * log of a tenant long after the tests of the pass were written.
 */
export function auditReasonGaps(
  vocabulary: AuditVocabulary,
  sourceFolders: readonly string[],
  readOnly: readonly string[] = [],
): string[] {
  return auditReasonsIn(sourceFolders).filter(
    (reason) =>
      !readOnly.includes(reason) &&
      auditWay(vocabulary, reason, applicationRoleName).text === reason,
  )
}
