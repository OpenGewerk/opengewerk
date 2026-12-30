import { plainInMarkdown } from '@opengewerk/platform-domain'
import { describe, expect, it } from 'vitest'

import { text } from './helpers.js'
import { inlineHtml, markdownHtml, markdownPrintJob } from './markdown.js'

/**
 * A document made as Markdown for the renderer (#319): the marks a template
 * uses become tags, every character of text is escaped, and a text a person
 * typed, escaped with `plainInMarkdown`, comes out as exactly that text.
 */
describe('a document made as Markdown', () => {
  /**
   * Opening brackets without the rest of a link cost a look each, not a look
   * to the end of the line: tens of thousands of them are read in a moment.
   */
  it('reads a line full of opening brackets in one pass', () => {
    const line = '['.repeat(50_000) + '[a](https://'.repeat(20_000)
    const started = performance.now()
    const html = inlineHtml(line)

    expect(performance.now() - started).toBeLessThan(1000)
    expect(html).toBe(text(line))
  })

  it('reads the marks of a line and escapes every character of text', () => {
    expect(inlineHtml('**Zusage:** `audit_entries` und <b>&')).toBe(
      '<strong>Zusage:</strong> <code>audit_entries</code> und &lt;b&gt;&amp;',
    )
    expect(inlineHtml('[Vorlage](https://opengewerk.de/auftragsverarbeitung/)')).toBe(
      '<a href="https://opengewerk.de/auftragsverarbeitung/">Vorlage</a>',
    )
    // A link anywhere else stays text, and an escaped mark is the character.
    expect(inlineHtml('[hier](javascript:alert(1))')).toBe('[hier](javascript:alert(1))')
    expect(inlineHtml('Elektro \\*Nord\\* \\| GmbH \\<script\\>')).toBe(
      'Elektro *Nord* | GmbH &lt;script&gt;',
    )
  })

  it('prints a typed text as that text, whatever marks it holds', () => {
    for (const typed of [
      '**fett** und _schräg_',
      '# Überschrift',
      '[DATEV](https://datev.example)',
      'A | B',
      '<img src=x onerror=alert(1)>',
      '`code` \\ Rückstrich',
    ]) {
      expect(inlineHtml(plainInMarkdown(typed))).toBe(text(typed))
    }
  })

  it('prints a typed line as a paragraph, though it begins like a list or a rule', () => {
    for (const typed of ['---', '- x', '-', '+ x', '1. x', '12) x', '-5 Grad', '1.5 mm²']) {
      expect(markdownHtml(plainInMarkdown(typed))).toBe(`<p>${text(typed)}</p>`)
    }

    // What marks nothing stays as it was typed.
    expect(['-5 Grad', '1.5 mm²', 'A - B'].map(plainInMarkdown)).toEqual([
      '-5 Grad',
      '1.5 mm²',
      'A - B',
    ])
    expect(['+ x', '12) x'].map(plainInMarkdown)).toEqual(['\\+ x', '12\\) x'])
    // Set in, or with nothing after it, a mark is one as well.
    expect(['  - x', '   1. x', '+', '1.'].map(plainInMarkdown)).toEqual([
      ' \\- x',
      ' 1\\. x',
      '\\+',
      '1\\.',
    ])
  })

  it('reads headings, paragraphs, lists and tables, with an escaped bar inside a cell', () => {
    expect(
      markdownHtml(
        [
          '# Titel',
          '',
          'Ein Absatz',
          '',
          '---',
          '',
          '- eins',
          '- zwei',
          '',
          '1. erst',
          '2. dann',
          '',
          '| Was | Stand |',
          '| --- | --- |',
          '| A \\| B | aus |',
        ].join('\n'),
      ),
    ).toBe(
      [
        '<h1>Titel</h1>',
        '<p>Ein Absatz</p>',
        '<hr>',
        '<ul><li>eins</li><li>zwei</li></ul>',
        '<ol><li>erst</li><li>dann</li></ol>',
        '<table><thead><tr><th>Was</th><th>Stand</th></tr></thead><tbody><tr><td>A | B</td><td>aus</td></tr></tbody></table>',
      ].join('\n'),
    )
  })

  it('escapes the sentence of the footer', () => {
    expect(markdownPrintJob('# Titel', 'Fuß <b>').footerHtml).toContain('Fuß &lt;b&gt;')
  })
})
