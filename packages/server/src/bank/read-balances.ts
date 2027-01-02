import { Part, withInvoiceXml } from '../purchase/invoice-xml.js'
import { centsOf, statementBudget, statementNamespace } from './read-camt.js'

/**
 * Whether the balances of a document fit its transactions (#1461): what was
 * there before and everything booked come to what is there after. Null where
 * it does not say enough to tell, which is no reason to warn anybody.
 *
 * Read on its own, because reading a statement in does not look at balances
 * and does not need them. Every transaction of the document counts here, also
 * those before the day the business begins with.
 */
export function balancesFit(bytes: Uint8Array): boolean | null {
  try {
    const fits = withInvoiceXml(
      bytes,
      (element) => {
        const namespace = element.namespaceUri

        if (!statementNamespace.test(namespace)) {
          return []
        }

        const root = new Part(element, new Set([namespace]))

        return [
          ...root.all('BkToCstmrStmt').flatMap((each) => each.all('Stmt')),
          ...root.all('BkToCstmrAcctRpt').flatMap((each) => each.all('Rpt')),
        ].map(fit)
      },
      // As much as reading it in may take: a long statement is no reason to say nothing.
      statementBudget(),
    )

    return fits.includes(false) ? false : fits.length === 0 || fits.includes(null) ? null : true
  } catch {
    return null
  }
}

function fit(report: Part): boolean | null {
  const balances = report.all('Bal')
  const kindOf = (balance: Part) => balance.text('Tp', 'CdOrPrtry', 'Cd')
  const of = (kind: string) => balances.find((balance) => kindOf(balance) === kind)
  const [before, after] = [of('OPBD') ?? of('PRCD'), of('CLBD')]

  const several = (kind: string) => balances.filter((each) => kindOf(each) === kind).length > 1

  // A balance in between belongs to a report that goes on in another one, and with one for each
  // day nothing says which belong together.
  if (
    before === undefined ||
    after === undefined ||
    of('ITBD') !== undefined ||
    ['OPBD', 'PRCD', 'CLBD'].some(several)
  ) {
    return null
  }

  const booked = report.all('Ntry').filter((entry) => entry.text('Sts') === 'BOOK')
  const amounts = [before, after, ...booked].map((each) =>
    (each.at('Amt').attribute('Ccy') ?? 'EUR') === 'EUR'
      ? centsOf(each.at('Amt'), each.text('CdtDbtInd'))
      : null,
  )

  if (amounts.includes(null)) {
    return null
  }

  const [opening = 0, closing = 0, ...moved] = amounts as readonly number[]

  return moved.reduce((sum, cents) => sum + cents, opening) === closing
}
