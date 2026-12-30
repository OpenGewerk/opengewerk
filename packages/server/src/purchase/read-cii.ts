import {
  centsOfAmount,
  type InvoiceParty,
  type ReceivedInvoice,
} from '@opengewerk/domain/received-invoice'
import type { XmlElement } from 'libxml2-wasm'

import { attachmentsOf } from './invoice-papers.js'
import { inOneLine, isIn, isTrue, Part, Values } from './invoice-xml.js'

/**
 * An invoice in UN/CEFACT CII (#337): XRechnung in this syntax, and what a
 * ZUGFeRD or Factur-X PDF carries inside.
 */
export function readCii(root: XmlElement): ReceivedInvoice {
  const invoice = new Part(root)
  const values = new Values()
  const document = invoice.at('ExchangedDocument')
  const transaction = invoice.at('SupplyChainTradeTransaction')
  const agreement = transaction.at('ApplicableHeaderTradeAgreement')
  const settlement = transaction.at('ApplicableHeaderTradeSettlement')
  const sums = settlement.at('SpecifiedTradeSettlementHeaderMonetarySummation')
  const terms = settlement.all('SpecifiedTradePaymentTerms')
  const period = settlement.at('BillingSpecifiedPeriod')
  const currency = settlement.text('InvoiceCurrencyCode')
  const day = (term: string, part: Part) => values.digits(term, part.at('DateTimeString'))
  // The tax may stand there twice, the second time in the currency of the
  // accounts (BT-111); the one of the invoice is the one that adds up.
  const taxTotals = sums.all('TaxTotalAmount')
  // Beside one that names its currency, one without says nothing of its own.
  const namedTotals = taxTotals.filter(
    (each) => currency !== null && each.attribute('currencyID') === currency,
  )
  const ownTotals =
    namedTotals.length > 0
      ? namedTotals
      : taxTotals.filter((each) => isIn(each.attribute('currencyID'), currency))
  // The standard does not count them where the tax adds nothing, but holds each
  // against the breakdown: nothing twice is fine, nothing beside something is not.
  const isNothing = ownTotals.every((each) => centsOfAmount(each.text() ?? '') === 0)
  const taxTotal = ownTotals[0] ?? new Part(null)

  return {
    syntax: 'cii',
    specification: invoice.text(
      'ExchangedDocumentContext',
      'GuidelineSpecifiedDocumentContextParameter',
      'ID',
    ),
    number: document.text('ID'),
    type: document.text('TypeCode'),
    issuedOn: day('BT-2', document.at('IssueDateTime')),
    dueOn: day(
      'BT-9',
      terms.map((each) => each.at('DueDateDateTime')).find((each) => each.exists) ?? new Part(null),
    ),
    deliveredOn: day(
      'BT-72',
      transaction.at(
        'ApplicableHeaderTradeDelivery',
        'ActualDeliverySupplyChainEvent',
        'OccurrenceDateTime',
      ),
    ),
    periodFrom: day('BT-73', period.at('StartDateTime')),
    periodUntil: day('BT-74', period.at('EndDateTime')),
    currency,
    buyerReference: agreement.text('BuyerReference'),
    orderReference: agreement.text('BuyerOrderReferencedDocument', 'IssuerAssignedID'),
    notes: document
      .all('IncludedNote')
      .map((note) => note.text('Content'))
      .filter((note) => note !== null),
    precedes: settlement.all('InvoiceReferencedDocument').map((each) => ({
      number: each.text('IssuerAssignedID'),
      on: day('BT-26', each.at('FormattedIssueDateTime')),
    })),
    seller: party(agreement.at('SellerTradeParty')),
    representativeVatId: registeredAs(agreement.at('SellerTaxRepresentativeTradeParty'), 'VA'),
    buyer: party(agreement.at('BuyerTradeParty')),
    lines: transaction.all('IncludedSupplyChainTradeLineItem').map((line, place) => {
      const product = line.at('SpecifiedTradeProduct')
      const price = line.at('SpecifiedLineTradeAgreement', 'NetPriceProductTradePrice')
      const quantity = line.at('SpecifiedLineTradeDelivery', 'BilledQuantity')
      const ofLine = line.at('SpecifiedLineTradeSettlement')
      const tax = ofLine.at('ApplicableTradeTax')

      return {
        number: line.text('AssociatedDocumentLineDocument', 'LineID'),
        name: product.text('Name'),
        description: product.text('Description'),
        sellerArticle: product.text('SellerAssignedID'),
        standardArticle: product.text('GlobalID'),
        note: line.text('AssociatedDocumentLineDocument', 'IncludedNote', 'Content'),
        quantity: values.decimal('BT-129', quantity, place),
        unit: quantity.attribute('unitCode'),
        unitPrice: values.decimal('BT-146', price.at('ChargeAmount'), place),
        priceBase: values.decimal('BT-149', price.at('BasisQuantity'), place),
        netCents: values.amount(
          'BT-131',
          ofLine.at('SpecifiedTradeSettlementLineMonetarySummation', 'LineTotalAmount'),
          place,
        ),
        category: tax.text('CategoryCode'),
        rate: values.decimal('BT-152', tax.at('RateApplicablePercent'), place),
      }
    }),
    allowances: settlement.all('SpecifiedTradeAllowanceCharge').map((each, place) => {
      const charge = isTrue(each.text('ChargeIndicator', 'Indicator'))

      return {
        charge,
        amountCents: values.amount(charge ? 'BT-99' : 'BT-92', each.at('ActualAmount'), place),
        reason: each.text('Reason') ?? each.text('ReasonCode'),
        category: each.text('CategoryTradeTax', 'CategoryCode'),
        rate: values.decimal(
          charge ? 'BT-103' : 'BT-96',
          each.at('CategoryTradeTax', 'RateApplicablePercent'),
          place,
        ),
      }
    }),
    taxes: settlement.all('ApplicableTradeTax').map((each, place) => ({
      category: each.text('CategoryCode'),
      rate: values.decimal('BT-119', each.at('RateApplicablePercent'), place),
      taxableCents: values.amount('BT-116', each.at('BasisAmount'), place),
      taxCents: values.amount('BT-117', each.at('CalculatedAmount'), place),
      exemption: each.text('ExemptionReason') ?? each.text('ExemptionReasonCode'),
    })),
    totals: {
      linesCents: values.amount('BT-106', sums.at('LineTotalAmount')),
      allowancesCents: values.amount('BT-107', sums.at('AllowanceTotalAmount')),
      chargesCents: values.amount('BT-108', sums.at('ChargeTotalAmount')),
      netCents: values.amount('BT-109', sums.at('TaxBasisTotalAmount')),
      taxCents: values.amount('BT-110', taxTotal),
      // Without its currency, the one of the accounts cannot be told from it.
      ...(currency !== null && ownTotals.length > 1 && !isNothing
        ? { taxGiven: ownTotals.length }
        : {}),
      // The one amount is taken as the tax of the invoice. The standard finds
      // none without its currency, and asks for one where there is tax.
      ...(currency !== null &&
      ownTotals.length === 1 &&
      taxTotal.attribute('currencyID') === null &&
      !isNothing
        ? { taxWithoutCurrency: true as const }
        : {}),
      grossCents: values.amount('BT-112', sums.at('GrandTotalAmount')),
      prepaidCents: values.amount('BT-113', sums.at('TotalPrepaidAmount')),
      roundingCents: values.amount('BT-114', sums.at('RoundingAmount')),
      payableCents: values.amount('BT-115', sums.at('DuePayableAmount')),
    },
    payments: settlement.all('SpecifiedTradeSettlementPaymentMeans').map((each) => {
      const account = each.at('PayeePartyCreditorFinancialAccount')

      return {
        means: each.text('TypeCode'),
        iban: account.text('IBANID') ?? account.text('ProprietaryID'),
        accountName: account.text('AccountName'),
        bic: each.text('PayeeSpecifiedCreditorFinancialInstitution', 'BICID'),
        reference: settlement.text('PaymentReference'),
      }
    }),
    paymentTerms:
      terms.map((each) => each.text('Description')).find((each) => each !== null) ?? null,
    attachments: attachmentsOf(root, values),
    unread: values.unread,
  }
}

function party(part: Part): InvoiceParty {
  const address = part.at('PostalTradeAddress')
  const contact = part.at('DefinedTradeContact')

  return {
    name: part.text('Name'),
    tradingName: part.text('SpecifiedLegalOrganization', 'TradingBusinessName'),
    vatId: registeredAs(part, 'VA'),
    taxNumber: registeredAs(part, 'FC'),
    registration: part.text('SpecifiedLegalOrganization', 'ID'),
    identifier: part.text('ID') ?? part.text('GlobalID'),
    street: address.text('LineOne'),
    addition: inOneLine(address.text('LineTwo'), address.text('LineThree')),
    postalCode: address.text('PostcodeCode'),
    city: address.text('CityName'),
    country: address.text('CountryID'),
    contactName: contact.text('PersonName') ?? contact.text('DepartmentName'),
    phone: contact.text('TelephoneUniversalCommunication', 'CompleteNumber'),
    email: contact.text('EmailURIUniversalCommunication', 'URIID'),
    electronicAddress: emailOf(part.at('URIUniversalCommunication', 'URIID')),
  }
}

/** The number a party has with the tax office: `VA` its VAT id, `FC` its tax number. */
function registeredAs(part: Part, scheme: 'VA' | 'FC'): string | null {
  return (
    part
      .all('SpecifiedTaxRegistration')
      .map((each) => each.at('ID'))
      .find((id) => id.attribute('schemeID') === scheme)
      ?.text() ?? null
  )
}

/** The electronic address of a party, where it is an e-mail address. */
function emailOf(address: Part): string | null {
  return address.attribute('schemeID') === 'EM' ? address.text() : null
}
