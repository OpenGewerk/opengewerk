import { describe, expect, it } from 'vitest'

import { code } from './source-code.js'

describe('the code of a source without its comments', () => {
  it('takes a comment wherever it stands', () => {
    expect(code('// whole\nconst a = 1 // at the end\n/* one\n * two */const b = 2\n')).toBe(
      '\nconst a = 1 \nconst b = 2\n',
    )
  })

  it('does not begin a comment in one', () => {
    expect(code('const a = 1 // like /*\nconst b = 2\n/* end */')).toBe(
      'const a = 1 \nconst b = 2\n',
    )
    expect(code("/* don't // */const a = 'b' // it's\n")).toBe("const a = 'b' \n")
  })

  it.each([
    "const a = 'https://example.org'",
    'const a = "src/**/*.ts"',
    "const a = 'it\\'s // one'",
    // Over the end of a line.
    "const a = 'one\\\n// two'",
    'const a = "one\\\n// two"',
    'const a = `one /* ${b}\n// two */`',
    'const a = b.replace(/\\/\\*.*\\//g, c)',
    "const a = b.split(/[/'*]/)",
    'const a = b / c / d',
    'const a = b[0] / c',
  ])('leaves the text, the template and the expression: %s', (text) => {
    expect(code(`${text} // gone`)).toBe(`${text} `)
  })
})
