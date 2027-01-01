import { readFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'

import { applicationRoleName, auditWay, type AuditVocabulary } from '@opengewerk/platform-domain'

import { code, codeFiles } from '../source-code.js'

/** `{ tenantId, ..., reason: ... }` or `{ ...identity, reason }`: who a transaction acts for, and why. */
const acting = /\{[^{}]*\breason\b[^{}]*\}/g
const given = /\breason:([^,}]*)/
/** A constant with what it is set to, over the lines a condition is broken into. */
const constant = /\bconst (\w+)(?:: [^=\n]+)? =\s*([^\n]*(?:\n\s+(?:[?:]|\|\||&&)[^\n]*)*)/g
/**
 * A text written out, in whichever quotes, that stands alone or as one of the
 * values a condition chooses from; one a value is set into says nothing, and
 * one something is compared with is none.
 */
const quoted = /(?:^|[?:]|\|\||&&)\s*(['"`])([^'"`$]+)\1(?!\s*[=!]==?)/g
/** A name in the same place. */
const chosen = /(?:^|[?:]|\|\||&&)\s*([A-Za-z_]\w*)\s*(?=$|:|\?\?|\|\||\n)/g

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
    .map((path) => ({
      path,
      text: code(readFileSync(path, 'utf8')).replace(/\$\{[^{}]*\}/g, '$$'),
    }))
    .map((file) => ({ ...file, constants: [...file.text.matchAll(constant)] }))

  type File = (typeof texts)[number]

  /** The texts an expression of a file comes down to. */
  const textsOf = (file: File, expression: string, asked: readonly string[] = []): string[] => [
    ...[...expression.matchAll(quoted)].map((match) => match[2] ?? ''),
    ...[...expression.matchAll(chosen)].flatMap(([, name = '']) => named(file, name, asked)),
  ]

  /** What a name stands for in a file: a constant of its own, or of the file it is imported from. */
  const named = (file: File, name: string, asked: readonly string[]): string[] => {
    const { path, text, constants } = file
    const key = `${path}:${name}`

    // A name that leads back to itself stands for nothing.
    if (asked.includes(key)) {
      return []
    }

    const found = new RegExp(
      `\\bimport\\s*(?:\\w+\\s*,\\s*)?\\{[^}]*?\\b(?:(\\w+)\\s+as\\s+)?${name}\\s*[,}][^;'"]*['"]([^'"]+)['"]`,
    ).exec(text)

    if (!found) {
      return constants
        .filter((match) => match[1] === name)
        .flatMap((match) => textsOf(file, match[2] ?? '', [...asked, key]))
    }

    const [, original = name, from = ''] = found
    const everywhere = texts.flatMap((other) =>
      other.constants
        .filter((match) => match[1] === original)
        .flatMap((match) => textsOf(other, match[2] ?? '', [...asked, key]))
        .map((value) => ({ path: other.path, value })),
    )
    const source = join(dirname(path), from).replace(/\.js$/, '.ts')
    const there = from.startsWith('.') ? everywhere.filter((match) => match.path === source) : []

    // Through a package or an index, the file that holds it is not said.
    return (there.length > 0 ? there : everywhere).map((match) => match.value)
  }

  const reasons = texts.flatMap((file) =>
    [...file.text.matchAll(acting)].flatMap(([actor]) => {
      // A conflict of the sync has a reason too, and acts for nobody.
      if (!/\btenantId\b|\.\.\./.test(actor) || /\b(?:kind|fields):/.test(actor)) {
        return []
      }

      return textsOf(file, given.exec(actor)?.[1]?.trim() ?? 'reason')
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
