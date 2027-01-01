import { readFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'

import { applicationRoleName, auditWay, type AuditVocabulary } from '@opengewerk/platform-domain'

import { code, codeFiles } from '../source-code.js'

/** A reason as a part of an object: with a value, or under the name of what it is set to. */
const part = /(?:^|,)\s*reason\s*(?::|,|$)/
const given = /\breason:([^,}]*)/
/**
 * A constant with what it is set to, over the lines a condition is broken
 * into: the next one begins with its sign, or this one ends with it.
 */
const constant =
  /\bconst (\w+)(?:: [^=\n]+)? =\s*([^\n]*(?:(?:\n\s+(?=[?:]|\|\||&&)|(?<=(?:[?:=<>(]|\|\||&&)[ \t]*)\n)[^\n]*)*)/g
/**
 * A text written out, in whichever quotes, that stands alone or as one of the
 * values a condition chooses from; one a value is set into says nothing, and
 * one something is compared with is none.
 */
const quoted = /(?:^|[?:]|\|\||&&)\s*(['"`])([^'"`$]+)\1(?!\s*[=!]==?)/g
/** A name in the same place. */
const chosen = /(?:^|[?:]|\|\||&&)\s*([A-Za-z_]\w*)\s*(?=$|:|\?\?|\|\||\n)/g
/** A name in the same place that something is looked up in, its square brackets taken out. */
const lookedUp =
  /(?:^|[?:]|\|\||&&)\s*([A-Za-z_]\w*)(?:(?:\?\.)?\$|\??\.\w+)\s*(?=$|:|\?\?|\|\||\n)/g
/** What only the compiler reads behind a value: that it is there, or what it is. */
const assertion = /(?<=[\w$'"`])(?:!(?!=)|\s+as\s+(?:const|string)\b)/g
/** The reason of a transaction set by a statement: written out, or what is put in. */
const setByStatement = /\bset_config\(\s*'app\.reason'\s*,\s*(?:'([^'$]+)'|\$\{([^{}]*)\})/g
const squareBrackets = /\[[^[\]]*\]/g
/** What an entry of a table stands under. */
const entryKey = /^\s*(?:\w+|'[^']*'|"[^"]*"|\$)\s*:/

/** Takes out what stands in brackets of its own, the innermost first. */
function without(brackets: RegExp, text: string): string {
  const shorter = text.replace(brackets, '$')

  return shorter === text ? text : without(brackets, shorter)
}

/**
 * The objects that say who a transaction acts for and why, as
 * `{ tenantId, ..., reason: ... }` or `{ ...identity, reason }`, each without
 * its own braces and those within it: a part may be there on a condition.
 */
function actorsIn(text: string): string[] {
  return [...text.matchAll(/\breason\b/g)].flatMap(({ index }) => {
    let [start, end] = [index, index]

    for (let depth = 0; start > 0 && depth <= 0;) {
      start -= 1
      depth += text[start] === '{' ? 1 : text[start] === '}' ? -1 : 0
    }

    for (let depth = 0; end < text.length && depth <= 0; end += 1) {
      depth += text[end] === '}' ? 1 : text[end] === '{' ? -1 : 0
    }

    const actor = without(/\{[^{}]*\}/g, text.slice(start + 1, end - 1))

    return part.test(without(/\([^()]*\)/g, actor)) ? [actor] : []
  })
}

/** Longer than any list of types is, so that a comparison is not read to the end of the file. */
const longestTypes = 2_000

/** Where a list of types that begins here ends, or null where none does. */
function endOfTypes(text: string, start: number): number | null {
  const last = Math.min(text.length, start + longestTypes)
  let depth = 0
  let braces = 0

  for (let at = start; at < last; at += 1) {
    const sign = text[at]

    if (sign === '{' || sign === '}') {
      braces += sign === '{' ? 1 : -1
    } else if (sign === '<') {
      depth += 1
    } else if (sign === '>' && text[at - 1] !== '=') {
      depth -= 1
    }

    if (depth === 0) {
      return at + 1
    }

    if (braces < 0 || (sign === ';' && braces === 0)) {
      return null
    }
  }

  return null
}

/** Takes out the types a call or a function names before its arguments. */
function withoutTypes(text: string): string {
  const kept: string[] = []
  let from = 0

  for (const { index } of text.matchAll(/(?<=\w)</g)) {
    const end = index < from ? null : endOfTypes(text, index)

    if (end !== null && text[end] === '(') {
      kept.push(text.slice(from, index))
      from = end
    }
  }

  return [...kept, text.slice(from)].join('')
}

/** A parameter that takes a reason, with what it is where nobody says one. */
const parameter = /\breason\??(?::\s*string\b|\s*=(?![=>]))/g
const itself = /^\s*reason\??(?::\s*string\b|\s*=(?![=>]))/
/** How a reason is written, unlike a sentence or the reason of a conflict. */
const key = /^[a-z][a-z0-9-]*(?:\.[a-z0-9_-]+)*$/
const opening = '([{'
const closing = ')]}'

/** What stands between a bracket and its end, divided at the commas of its own. */
function partsFrom(text: string, start: number): string[] {
  const parts: string[] = []
  let depth = 0
  let quote = ''
  let from = start

  for (let at = start; at < text.length; at += 1) {
    const sign = text[at] ?? ''

    if (quote !== '') {
      if (sign === '\\') {
        at += 1
      } else if (sign === quote) {
        quote = ''
      }
    } else if (`'"\``.includes(sign)) {
      quote = sign
    } else if (opening.includes(sign)) {
      depth += 1
    } else if (closing.includes(sign) && depth > 0) {
      depth -= 1
    } else if (closing.includes(sign)) {
      return [...parts, text.slice(from, at)]
    } else if (sign === ',' && depth === 0) {
      parts.push(text.slice(from, at))
      from = at + 1
    }
  }

  return []
}

/** The functions of a file that take a reason, as which argument, and what it is for want of one. */
function takersIn(
  text: string,
): { readonly name: string; readonly at: number; readonly otherwise: string }[] {
  return [...text.matchAll(parameter)].flatMap(({ 0: written, index }) => {
    let start = index

    for (let depth = 0; start > 0 && depth <= 0;) {
      start -= 1

      const sign = text[start] ?? ''

      depth += opening.includes(sign) ? 1 : closing.includes(sign) ? -1 : 0
    }

    const name =
      text[start] === '('
        ? /(\w+)\s*(?:[:=]\s*(?:async\s*)?(?:<[^()]*>)?)?$/.exec(
            text.slice(Math.max(0, start - 200), start),
          )?.[1]
        : undefined

    if (name === undefined) {
      return []
    }

    // A comma between the types of a parameter divides no arguments.
    const before = without(/<[^<>()]*>/g, text.slice(start + 1, index))
    const [whole = ''] = partsFrom(text, index)

    return [
      {
        name,
        at: partsFrom(`${before})`, 0).length - 1,
        otherwise: whole.slice(written.length).replace(/^\s*=/, '').trim(),
      },
    ]
  })
}

/**
 * The reasons the code under some folders hands to a transaction as text of
 * its own, each once: beside who acts, or on the way there, as an argument or a
 * part of an object named `reason`, or in a statement that sets it. The right of
 * a route is not among them: it comes with the identity, and the vocabulary names
 * every right.
 */
export function auditReasonsIn(sourceFolders: readonly string[]): string[] {
  // The kits of the tests act as well, and no log of a tenant shows it.
  const texts = sourceFolders
    .flatMap(codeFiles)
    .filter((path) => !/^(?:probe|test)-/.test(basename(path)))
    .map((path) => ({ path, whole: code(readFileSync(path, 'utf8')) }))
    // A value set into a text has braces of its own.
    .map((file) => ({
      ...file,
      text: withoutTypes(file.whole.replace(/\$\{[^{}]*\}/g, '$$')),
    }))
    .map((file) => ({ ...file, constants: [...file.text.matchAll(constant)] }))

  type File = (typeof texts)[number]

  /** The texts an expression of a file comes down to. What a value is looked up by is none. */
  const textsOf = (file: File, expression: string, asked: readonly string[] = []): string[] => {
    const said = without(squareBrackets, expression).replace(assertion, '')

    return [
      ...[...said.matchAll(quoted)].map((match) => match[2] ?? ''),
      ...[...said.matchAll(chosen)].flatMap(([, name = '']) => named(file, name, asked, setTo)),
      ...[...said.matchAll(lookedUp)].flatMap(([, name = '']) => named(file, name, asked, heldIn)),
    ]
  }

  /** The texts of a constant, by what of it is asked for. */
  type Reading = (file: File, constant: RegExpExecArray, asked: readonly string[]) => string[]

  const setTo: Reading = (file, match, asked) => textsOf(file, match[2] ?? '', asked)

  /** Of a table or a list, whatever it holds: which of it is looked up nobody knows here. */
  const heldIn: Reading = (file, match, asked) => {
    const start = match.index + match[0].length - (match[2] ?? '').length

    return '{['.includes(file.text[start] ?? ' ')
      ? partsFrom(file.text, start + 1).flatMap((each) =>
          textsOf(file, without(squareBrackets, each).replace(entryKey, '').trim(), asked),
        )
      : []
  }

  /** What a name stands for in a file: a constant of its own, or of the file it is imported from. */
  const named = (
    file: File,
    name: string,
    asked: readonly string[],
    reading: Reading,
  ): string[] => {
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
        .flatMap((match) => reading(file, match, [...asked, key]))
    }

    const [, original = name, from = ''] = found
    const everywhere = texts.flatMap((other) =>
      other.constants
        .filter((match) => match[1] === original)
        .flatMap((match) => reading(other, match, [...asked, key]))
        .map((value) => ({ path: other.path, value })),
    )
    const source = join(dirname(path), from).replace(/\.js$/, '.ts')
    const there = from.startsWith('.') ? everywhere.filter((match) => match.path === source) : []

    // Through a package or an index, the file that holds it is not said.
    return (there.length > 0 ? there : everywhere).map((match) => match.value)
  }

  const beside = texts.flatMap((file) =>
    actorsIn(file.text).flatMap((actor) => {
      // A conflict of the sync has a reason too, and so has a scan that failed:
      // they act for nobody.
      if (/\b(?:kind|fields|state|outcome):/.test(actor)) {
        return []
      }

      const reason = given.exec(without(squareBrackets, actor))?.[1]
      const found = textsOf(file, reason?.trim() ?? 'reason')

      // Where nothing says who acts, it may be the reason of anything.
      return /\btenantId\b|\.\.\./.test(actor)
        ? found
        : found.filter((text) => key.test(text) && text.includes('.'))
    }),
  )

  const takers = texts.flatMap((file) => takersIn(file.text).map((taker) => ({ ...taker, file })))
  const calls = new RegExp(
    `\\b(${takers.map(({ name }) => name).join('|') || '$^'})\\s*(?:\\?\\.)?\\(`,
    'g',
  )
  const handedOn = texts.flatMap((file) =>
    [...file.text.matchAll(calls)].flatMap((match) => {
      const parts = partsFrom(file.text, match.index + match[0].length)

      // Where the function itself is written, its types are no reasons.
      if (parts.some((each) => itself.test(each))) {
        return []
      }

      const places = takers.filter(({ name }) => name === match[1]).map(({ at }) => at)

      return [...new Set(places)].flatMap((at) => textsOf(file, (parts[at] ?? '').trim()))
    }),
  )
  const otherwise = takers.flatMap((taker) => textsOf(taker.file, taker.otherwise))
  const stated = texts.flatMap((file) =>
    [...file.whole.matchAll(setByStatement)].flatMap(([, written, put = '']) =>
      written === undefined ? textsOf(file, put.trim()) : [written],
    ),
  )

  return [
    ...new Set([
      ...beside,
      ...[...handedOn, ...otherwise, ...stated].filter((text) => key.test(text)),
    ]),
  ].sort()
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
