import { readdirSync } from 'node:fs'
import { join } from 'node:path'

// The source of an application as text, for the tests that read it.

/** The code of an application under a folder, without its tests. */
export function codeFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name)

    if (entry.isDirectory()) {
      return codeFiles(path)
    }

    return entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts') ? [path] : []
  })
}

/**
 * What can hold the signs of a comment without being one: a text in quotes, a
 * template up to its next backtick, and a regular expression, which stands
 * where a value can begin.
 */
const literal = [
  String.raw`'(?:\\[\s\S]|[^'\\\n])*'`,
  String.raw`"(?:\\[\s\S]|[^"\\\n])*"`,
  '`(?:\\\\[\\s\\S]|[^`\\\\])*`',
  String.raw`(?<=(?:^|[=(,:;!&|?{}[>]|\breturn)\s*)\/(?![*/])(?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/\\[\n])+\/`,
].join('|')
const comment = String.raw`\/\*[\s\S]*?\*\/|\/\/.*`
const literalOrComment = new RegExp(`(${literal})|${comment}`, 'g')

/**
 * The text without its comments, at the end of a line as well: what is written
 * out in one does nothing. A template is taken up to its next backtick, and an
 * expression only where a value can begin: a comment inside `${}` stays, and the
 * signs of one in a template within a template, or in an expression right behind
 * `if (…)`, begin one.
 */
export function code(text: string): string {
  return text.replace(literalOrComment, (_, kept: string | undefined) => kept ?? '')
}
