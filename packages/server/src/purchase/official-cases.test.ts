import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import { invoiceFindings } from '@opengewerk/domain/received-invoice'
import { describe, expect, it } from 'vitest'

import { readInvoiceXml } from './receive-invoice.js'

/**
 * Our rules for an e-invoice held against the official cases of EN 16931
 * (opengewerk#1339): for each rule of ours the files beside this one say where
 * it has to object and where it must not. Where they come from and under which
 * licence stands in their folder.
 */
const cases = join(import.meta.dirname, 'en16931')

interface OfficialCase {
  readonly name: string
  readonly xml: string
  /** The rules the case is about, and whether each has to object. */
  readonly expected: readonly { readonly rule: string; readonly objects: boolean }[]
}

/** The cases of one file: each an assertion and the invoice it is about. */
function casesOf(folder: string, file: string): OfficialCase[] {
  const text = readFileSync(join(cases, folder, file), 'utf8')

  return [...text.matchAll(/<test(?: [^>]*)?>([\s\S]*?)<\/test>/g)].map(([, body = ''], index) => {
    const [assertion = ''] = /<assert>[\s\S]*?<\/assert>/.exec(body) ?? []

    return {
      name: `${folder}/${file}, case ${String(index + 1)}`,
      xml: body.slice(body.indexOf(assertion) + assertion.length).trim(),
      expected: [...assertion.matchAll(/<(success|error)[^>]*>\s*([^<]+?)\s*</g)].map(
        ([, outcome, rule = '']) => ({ rule, objects: outcome === 'error' }),
      ),
    }
  })
}

const all = readdirSync(cases, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .flatMap(({ name }) => readdirSync(join(cases, name)).flatMap((file) => casesOf(name, file)))

/**
 * A credit note that writes its line as an invoice does, `InvoiceLine`: the
 * schema of a credit note knows no such element, and so we read no line there.
 */
const readsNoLine = 'CreditNote-unit-UBL/BR-CL-18.xml, case 2'

describe('the official cases of EN 16931', () => {
  it('are all there, and each says what it expects', () => {
    expect(all.length).toBe(292)
    expect(all.filter((each) => each.expected.length === 0)).toEqual([])
    expect(all.some((each) => each.name === readsNoLine)).toBe(true)
  })

  it('are judged by our rules as the standard does', () => {
    const different = all
      .filter((each) => each.name !== readsNoLine)
      .flatMap(({ name, xml, expected }) => {
        const found = invoiceFindings(readInvoiceXml(Buffer.from(xml))).map((each) => each.rule)

        return expected
          .filter(({ rule, objects }) => found.includes(rule) !== objects)
          .map(({ rule, objects }) => `${name}: ${rule} ${objects ? 'says nothing' : 'objects'}`)
      })

    expect(different).toEqual([])
  })
})
