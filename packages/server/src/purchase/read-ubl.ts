import type { InvoiceParty, ReceivedInvoice } from '@opengewerk/domain/received-invoice'
import type { XmlElement } from 'libxml2-wasm'

import { attachmentsOf } from './invoice-papers.js'
import { inOneLine, isIn, isTrue, Part, Values } from './invoice-xml.js'

/**
 * An invoice in UBL 2.1 (#337), the syntax Peppol and most authorities use: an
 * `Invoice`, or a `CreditNote` with a few elements under other names.
 */
export function readUbl(root: XmlElement): ReceivedInvoice {
  const invoice = new Part(root)
  const values = new Values()
  const credit = root.name === 'CreditNote'
  const currency = invoice.text('DocumentCurrencyCode')
  const totals = invoice.at('LegalMonetaryTotal')
  const period = invoice.at('InvoicePeriod')
  const means = invoice.all('PaymentMeans')
  // Twice where the accounts are kept in another currency (BT-111), then only
  // the one of the invoice has the breakdown.
  const taxTotals = invoice.all('TaxTotal')
  const ownTotals = taxTotals.filter((each) =>
    isIn(each.at('TaxAmount').attribute('currencyID'), currency),
  )
  const taxTotal = ownTotals[0] ?? new Part(null)

  return {
    syntax: 'ubl',
    specification: invoice.text('CustomizationID'),
    number: invoice.text('ID'),
    type: invoice.text(credit ? 'CreditNoteTypeCode' : 'InvoiceTypeCode'),
    issuedOn: values.day('BT-2', invoice.at('IssueDate')),
    // A credit note has no day of its own and says it with the way to pay.
    dueOn: values.day(
      'BT-9',
      credit
        ? (means.map((each) => each.at('PaymentDueDate')).find((each) => each.exists) ??
            new Part(null))
        : invoice.at('DueDate'),
    ),
    deliveredOn: values.day('BT-72', invoice.at('Delivery', 'ActualDeliveryDate')),
    periodFrom: values.day('BT-73', period.at('StartDate')),
    periodUntil: values.day('BT-74', period.at('EndDate')),
    currency,
    buyerReference: invoice.text('BuyerReference'),
    orderReference: invoice.text('OrderReference', 'ID'),
    notes: invoice
      .all('Note')
      .map((note) => note.text())
      .filter((note) => note !== null),
    precedes: invoice.all('BillingReference').map((each) => {
      const document = each.at('InvoiceDocumentReference')

      return { number: document.text('ID'), on: values.day('BT-26', document.at('IssueDate')) }
    }),
    seller: party(invoice.at('AccountingSupplierParty', 'Party')),
    representativeVatId:
      invoice
        .at('TaxRepresentativeParty')
        .all('PartyTaxScheme')
        .find((each) => each.text('TaxScheme', 'ID') === 'VAT')
        ?.text('CompanyID') ?? null,
    buyer: party(invoice.at('AccountingCustomerParty', 'Party')),
    lines: invoice.all(credit ? 'CreditNoteLine' : 'InvoiceLine').map((line, place) => {
      const item = line.at('Item')
      const quantity = line.at(credit ? 'CreditedQuantity' : 'InvoicedQuantity')
      const tax = item.at('ClassifiedTaxCategory')

      return {
        number: line.text('ID'),
        name: item.text('Name'),
        description: item.text('Description'),
        sellerArticle: item.text('SellersItemIdentification', 'ID'),
        standardArticle: item.text('StandardItemIdentification', 'ID'),
        note: line.text('Note'),
        quantity: values.decimal('BT-129', quantity, place),
        unit: quantity.attribute('unitCode'),
        unitPrice: values.decimal('BT-146', line.at('Price', 'PriceAmount'), place),
        priceBase: values.decimal('BT-149', line.at('Price', 'BaseQuantity'), place),
        netCents: values.amount('BT-131', line.at('LineExtensionAmount'), place),
        category: tax.text('ID'),
        rate: values.decimal('BT-152', tax.at('Percent'), place),
      }
    }),
    allowances: invoice.all('AllowanceCharge').map((each, place) => {
      const charge = isTrue(each.text('ChargeIndicator'))

      return {
        charge,
        amountCents: values.amount(charge ? 'BT-99' : 'BT-92', each.at('Amount'), place),
        reason: each.text('AllowanceChargeReason') ?? each.text('AllowanceChargeReasonCode'),
        category: each.text('TaxCategory', 'ID'),
        rate: values.decimal(charge ? 'BT-103' : 'BT-96', each.at('TaxCategory', 'Percent'), place),
      }
    }),
    taxes: taxTotal.all('TaxSubtotal').map((each, place) => {
      const category = each.at('TaxCategory')

      return {
        category: category.text('ID'),
        rate: values.decimal('BT-119', category.at('Percent'), place),
        taxableCents: values.amount('BT-116', each.at('TaxableAmount'), place),
        taxCents: values.amount('BT-117', each.at('TaxAmount'), place),
        exemption: category.text('TaxExemptionReason') ?? category.text('TaxExemptionReasonCode'),
      }
    }),
    totals: {
      linesCents: values.amount('BT-106', totals.at('LineExtensionAmount')),
      allowancesCents: values.amount('BT-107', totals.at('AllowanceTotalAmount')),
      chargesCents: values.amount('BT-108', totals.at('ChargeTotalAmount')),
      netCents: values.amount('BT-109', totals.at('TaxExclusiveAmount')),
      taxCents: values.amount('BT-110', taxTotal.at('TaxAmount')),
      // Without its currency, the one of the accounts cannot be told from it.
      ...(currency !== null && ownTotals.length > 1 ? { taxGiven: ownTotals.length } : {}),
      grossCents: values.amount('BT-112', totals.at('TaxInclusiveAmount')),
      prepaidCents: values.amount('BT-113', totals.at('PrepaidAmount')),
      roundingCents: values.amount('BT-114', totals.at('PayableRoundingAmount')),
      payableCents: values.amount('BT-115', totals.at('PayableAmount')),
    },
    payments: means.map((each) => {
      const account = each.at('PayeeFinancialAccount')

      return {
        means: each.text('PaymentMeansCode'),
        iban: account.text('ID'),
        accountName: account.text('Name'),
        bic: account.text('FinancialInstitutionBranch', 'ID'),
        reference: each.text('PaymentID'),
      }
    }),
    paymentTerms: invoice.text('PaymentTerms', 'Note'),
    attachments: attachmentsOf(root, values),
    unread: values.unread,
  }
}

function party(part: Part): InvoiceParty {
  const address = part.at('PostalAddress')
  const contact = part.at('Contact')
  const legal = part.at('PartyLegalEntity')
  const schemes = part.all('PartyTaxScheme')
  const isVat = (each: Part) => each.text('TaxScheme', 'ID') === 'VAT'
  const endpoint = part.at('EndpointID')

  return {
    name: legal.text('RegistrationName') ?? part.text('PartyName', 'Name'),
    tradingName: legal.text('RegistrationName') === null ? null : part.text('PartyName', 'Name'),
    vatId: schemes.find(isVat)?.text('CompanyID') ?? null,
    taxNumber: schemes.find((each) => !isVat(each))?.text('CompanyID') ?? null,
    registration: legal.text('CompanyID'),
    identifier: part.text('PartyIdentification', 'ID'),
    street: address.text('StreetName'),
    addition: inOneLine(address.text('AdditionalStreetName'), address.text('AddressLine', 'Line')),
    postalCode: address.text('PostalZone'),
    city: address.text('CityName'),
    country: address.text('Country', 'IdentificationCode'),
    contactName: contact.text('Name'),
    phone: contact.text('Telephone'),
    email: contact.text('ElectronicMail'),
    electronicAddress: endpoint.attribute('schemeID') === 'EM' ? endpoint.text() : null,
  }
}
