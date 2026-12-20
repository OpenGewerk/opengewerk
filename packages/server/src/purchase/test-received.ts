/**
 * Two invoices in UBL as other software writes them (#337): OpenGewerk writes
 * CII only, so these are by hand, with what a supplier puts in and a writer of
 * one's own would not think of. The names are made up.
 */

const party = (role: 'Supplier' | 'Customer', inner: string) =>
  `<cac:Accounting${role}Party><cac:Party>${inner}</cac:Party></cac:Accounting${role}Party>`

const seller = party(
  'Supplier',
  `<cbc:EndpointID schemeID="EM">rechnung@elektro-grosshandel.example</cbc:EndpointID>
   <cac:PartyIdentification><cbc:ID>L-4711</cbc:ID></cac:PartyIdentification>
   <cac:PartyName><cbc:Name>EGH</cbc:Name></cac:PartyName>
   <cac:PostalAddress>
     <cbc:StreetName>Industriestraße 5</cbc:StreetName>
     <cbc:AdditionalStreetName>Tor 2</cbc:AdditionalStreetName>
     <cbc:CityName>Mannheim</cbc:CityName>
     <cbc:PostalZone>68169</cbc:PostalZone>
     <cac:Country><cbc:IdentificationCode>DE</cbc:IdentificationCode></cac:Country>
   </cac:PostalAddress>
   <cac:PartyTaxScheme>
     <cbc:CompanyID>38001/12345</cbc:CompanyID>
     <cac:TaxScheme><cbc:ID>FC</cbc:ID></cac:TaxScheme>
   </cac:PartyTaxScheme>
   <cac:PartyTaxScheme>
     <cbc:CompanyID>DE123456789</cbc:CompanyID>
     <cac:TaxScheme><cbc:ID>VAT</cbc:ID></cac:TaxScheme>
   </cac:PartyTaxScheme>
   <cac:PartyLegalEntity>
     <cbc:RegistrationName>Elektro-Großhandel Müller GmbH &amp; Co. KG</cbc:RegistrationName>
     <cbc:CompanyID>HRA 700123</cbc:CompanyID>
   </cac:PartyLegalEntity>
   <cac:Contact>
     <cbc:Name>Jana Öztürk</cbc:Name>
     <cbc:Telephone>0621 1234-0</cbc:Telephone>
     <cbc:ElectronicMail>j.oeztuerk@elektro-grosshandel.example</cbc:ElectronicMail>
   </cac:Contact>`,
)

const buyer = party(
  'Customer',
  `<cac:PostalAddress>
     <cbc:StreetName>Werkstraße 1</cbc:StreetName>
     <cbc:CityName>Heidelberg</cbc:CityName>
     <cbc:PostalZone>69115</cbc:PostalZone>
     <cac:Country><cbc:IdentificationCode>DE</cbc:IdentificationCode></cac:Country>
   </cac:PostalAddress>
   <cac:PartyLegalEntity><cbc:RegistrationName>Nordwind Elektro</cbc:RegistrationName></cac:PartyLegalEntity>`,
)

const namespaces = (root: 'Invoice' | 'CreditNote') =>
  `xmlns="urn:oasis:names:specification:ubl:schema:xsd:${root}-2"
   xmlns:cac="urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2"
   xmlns:cbc="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2"`

const taxScheme = '<cac:TaxScheme><cbc:ID>VAT</cbc:ID></cac:TaxScheme>'

/**
 * Material at 19 % and a book at 7 %, with a discount on the whole and the
 * freight, a second tax total in another currency, two accounts, and the
 * delivery note inside the file.
 */
export const ublInvoice = `<?xml version="1.0" encoding="UTF-8"?>
<Invoice ${namespaces('Invoice')}>
  <cbc:CustomizationID>urn:cen.eu:en16931:2017#compliant#urn:xeinkauf.de:kosit:xrechnung_3.0</cbc:CustomizationID>
  <cbc:ProfileID>urn:fdc:peppol.eu:2017:poacc:billing:01:1.0</cbc:ProfileID>
  <cbc:ID>RG-88123</cbc:ID>
  <cbc:IssueDate>2026-12-01</cbc:IssueDate>
  <cbc:DueDate>2026-12-31</cbc:DueDate>
  <cbc:InvoiceTypeCode>380</cbc:InvoiceTypeCode>
  <cbc:Note>Es gelten unsere Lieferbedingungen.</cbc:Note>
  <cbc:Note> </cbc:Note>
  <cbc:DocumentCurrencyCode>EUR</cbc:DocumentCurrencyCode>
  <cbc:TaxCurrencyCode>CHF</cbc:TaxCurrencyCode>
  <cbc:BuyerReference>Auftrag 2026-0042</cbc:BuyerReference>
  <cac:InvoicePeriod>
    <cbc:StartDate>2026-11-01</cbc:StartDate>
    <cbc:EndDate>2026-11-30</cbc:EndDate>
  </cac:InvoicePeriod>
  <cac:OrderReference><cbc:ID>B-17</cbc:ID></cac:OrderReference>
  <cac:BillingReference>
    <cac:InvoiceDocumentReference>
      <cbc:ID>RG-88001</cbc:ID>
      <cbc:IssueDate>2026-11-02</cbc:IssueDate>
    </cac:InvoiceDocumentReference>
  </cac:BillingReference>
  <cac:AdditionalDocumentReference>
    <cbc:ID>Lieferschein 5512</cbc:ID>
    <cac:Attachment>
      <cbc:EmbeddedDocumentBinaryObject mimeCode="application/pdf" filename="lieferschein-5512.pdf">JVBERi0xLjcK</cbc:EmbeddedDocumentBinaryObject>
    </cac:Attachment>
  </cac:AdditionalDocumentReference>
  <cac:AdditionalDocumentReference><cbc:ID>nur genannt</cbc:ID></cac:AdditionalDocumentReference>
  ${seller}
  ${buyer}
  <cac:Delivery><cbc:ActualDeliveryDate>2026-11-28</cbc:ActualDeliveryDate></cac:Delivery>
  <cac:PaymentMeans>
    <cbc:PaymentMeansCode>58</cbc:PaymentMeansCode>
    <cbc:PaymentID>RG-88123</cbc:PaymentID>
    <cac:PayeeFinancialAccount>
      <cbc:ID>DE02120300000000202051</cbc:ID>
      <cbc:Name>Elektro-Großhandel Müller</cbc:Name>
      <cac:FinancialInstitutionBranch><cbc:ID>BYLADEM1001</cbc:ID></cac:FinancialInstitutionBranch>
    </cac:PayeeFinancialAccount>
  </cac:PaymentMeans>
  <cac:PaymentMeans>
    <cbc:PaymentMeansCode>58</cbc:PaymentMeansCode>
    <cac:PayeeFinancialAccount><cbc:ID>DE02500105170137075030</cbc:ID></cac:PayeeFinancialAccount>
  </cac:PaymentMeans>
  <cac:PaymentTerms><cbc:Note>#SKONTO#TAGE=10#PROZENT=2.00#</cbc:Note></cac:PaymentTerms>
  <cac:AllowanceCharge>
    <cbc:ChargeIndicator>false</cbc:ChargeIndicator>
    <cbc:AllowanceChargeReason>Jahresrabatt</cbc:AllowanceChargeReason>
    <cbc:Amount currencyID="EUR">10.00</cbc:Amount>
    <cac:TaxCategory><cbc:ID>S</cbc:ID><cbc:Percent>19</cbc:Percent>${taxScheme}</cac:TaxCategory>
  </cac:AllowanceCharge>
  <cac:AllowanceCharge>
    <cbc:ChargeIndicator>true</cbc:ChargeIndicator>
    <cbc:AllowanceChargeReasonCode>FC</cbc:AllowanceChargeReasonCode>
    <cbc:Amount currencyID="EUR">15.00</cbc:Amount>
    <cac:TaxCategory><cbc:ID>S</cbc:ID><cbc:Percent>19</cbc:Percent>${taxScheme}</cac:TaxCategory>
  </cac:AllowanceCharge>
  <cac:TaxTotal><cbc:TaxAmount currencyID="CHF">20.41</cbc:TaxAmount></cac:TaxTotal>
  <cac:TaxTotal>
    <cbc:TaxAmount currencyID="EUR">21.75</cbc:TaxAmount>
    <cac:TaxSubtotal>
      <cbc:TaxableAmount currencyID="EUR">105.00</cbc:TaxableAmount>
      <cbc:TaxAmount currencyID="EUR">19.95</cbc:TaxAmount>
      <cac:TaxCategory><cbc:ID>S</cbc:ID><cbc:Percent>19</cbc:Percent>${taxScheme}</cac:TaxCategory>
    </cac:TaxSubtotal>
    <cac:TaxSubtotal>
      <cbc:TaxableAmount currencyID="EUR">25.70</cbc:TaxableAmount>
      <cbc:TaxAmount currencyID="EUR">1.80</cbc:TaxAmount>
      <cac:TaxCategory><cbc:ID>S</cbc:ID><cbc:Percent>7.00</cbc:Percent>${taxScheme}</cac:TaxCategory>
    </cac:TaxSubtotal>
  </cac:TaxTotal>
  <cac:LegalMonetaryTotal>
    <cbc:LineExtensionAmount currencyID="EUR">125.70</cbc:LineExtensionAmount>
    <cbc:TaxExclusiveAmount currencyID="EUR">130.70</cbc:TaxExclusiveAmount>
    <cbc:TaxInclusiveAmount currencyID="EUR">152.45</cbc:TaxInclusiveAmount>
    <cbc:AllowanceTotalAmount currencyID="EUR">10.00</cbc:AllowanceTotalAmount>
    <cbc:ChargeTotalAmount currencyID="EUR">15.00</cbc:ChargeTotalAmount>
    <cbc:PrepaidAmount currencyID="EUR">50.00</cbc:PrepaidAmount>
    <cbc:PayableAmount currencyID="EUR">102.45</cbc:PayableAmount>
  </cac:LegalMonetaryTotal>
  <cac:InvoiceLine>
    <cbc:ID>1</cbc:ID>
    <cbc:Note>Trommel</cbc:Note>
    <cbc:InvoicedQuantity unitCode="MTR">250</cbc:InvoicedQuantity>
    <cbc:LineExtensionAmount currencyID="EUR">100.00</cbc:LineExtensionAmount>
    <cac:Item>
      <cbc:Description>Mantelleitung, grau</cbc:Description>
      <cbc:Name>NYM-J 3x1,5</cbc:Name>
      <cac:SellersItemIdentification><cbc:ID>K-315</cbc:ID></cac:SellersItemIdentification>
      <cac:StandardItemIdentification><cbc:ID schemeID="0160">4012345678901</cbc:ID></cac:StandardItemIdentification>
      <cac:ClassifiedTaxCategory><cbc:ID>S</cbc:ID><cbc:Percent>19</cbc:Percent>${taxScheme}</cac:ClassifiedTaxCategory>
    </cac:Item>
    <cac:Price>
      <cbc:PriceAmount currencyID="EUR">40.0000</cbc:PriceAmount>
      <cbc:BaseQuantity unitCode="MTR">100</cbc:BaseQuantity>
    </cac:Price>
  </cac:InvoiceLine>
  <cac:InvoiceLine>
    <cbc:ID>2</cbc:ID>
    <cbc:InvoicedQuantity unitCode="H87">1</cbc:InvoicedQuantity>
    <cbc:LineExtensionAmount currencyID="EUR">25.70</cbc:LineExtensionAmount>
    <cac:Item>
      <cbc:Name>Tabellenbuch Elektrotechnik</cbc:Name>
      <cac:ClassifiedTaxCategory><cbc:ID>S</cbc:ID><cbc:Percent>7.00</cbc:Percent>${taxScheme}</cac:ClassifiedTaxCategory>
    </cac:Item>
    <cac:Price><cbc:PriceAmount currencyID="EUR">25.70</cbc:PriceAmount></cac:Price>
  </cac:InvoiceLine>
</Invoice>
`

/** A drum that went back, as the document of its own UBL has for a credit note. */
export const ublCreditNote = `<?xml version="1.0" encoding="UTF-8"?>
<CreditNote ${namespaces('CreditNote')}>
  <cbc:CustomizationID>urn:cen.eu:en16931:2017</cbc:CustomizationID>
  <cbc:ID>GS-210</cbc:ID>
  <cbc:IssueDate>2026-12-08+01:00</cbc:IssueDate>
  <cbc:CreditNoteTypeCode>381</cbc:CreditNoteTypeCode>
  <cbc:DocumentCurrencyCode>EUR</cbc:DocumentCurrencyCode>
  <cac:BillingReference>
    <cac:InvoiceDocumentReference><cbc:ID>RG-88123</cbc:ID></cac:InvoiceDocumentReference>
  </cac:BillingReference>
  ${seller}
  ${buyer}
  <cac:PaymentMeans>
    <cbc:PaymentMeansCode>58</cbc:PaymentMeansCode>
    <cbc:PaymentDueDate>2026-12-22</cbc:PaymentDueDate>
    <cac:PayeeFinancialAccount><cbc:ID>DE02120300000000202051</cbc:ID></cac:PayeeFinancialAccount>
  </cac:PaymentMeans>
  <cac:TaxTotal>
    <cbc:TaxAmount currencyID="EUR">19.00</cbc:TaxAmount>
    <cac:TaxSubtotal>
      <cbc:TaxableAmount currencyID="EUR">100.00</cbc:TaxableAmount>
      <cbc:TaxAmount currencyID="EUR">19.00</cbc:TaxAmount>
      <cac:TaxCategory><cbc:ID>S</cbc:ID><cbc:Percent>19</cbc:Percent>${taxScheme}</cac:TaxCategory>
    </cac:TaxSubtotal>
  </cac:TaxTotal>
  <cac:LegalMonetaryTotal>
    <cbc:LineExtensionAmount currencyID="EUR">100.00</cbc:LineExtensionAmount>
    <cbc:TaxExclusiveAmount currencyID="EUR">100.00</cbc:TaxExclusiveAmount>
    <cbc:TaxInclusiveAmount currencyID="EUR">119.00</cbc:TaxInclusiveAmount>
    <cbc:PayableAmount currencyID="EUR">119.00</cbc:PayableAmount>
  </cac:LegalMonetaryTotal>
  <cac:CreditNoteLine>
    <cbc:ID>1</cbc:ID>
    <cbc:CreditedQuantity unitCode="MTR">250</cbc:CreditedQuantity>
    <cbc:LineExtensionAmount currencyID="EUR">100.00</cbc:LineExtensionAmount>
    <cac:Item>
      <cbc:Name>NYM-J 3x1,5</cbc:Name>
      <cac:ClassifiedTaxCategory><cbc:ID>S</cbc:ID><cbc:Percent>19</cbc:Percent>${taxScheme}</cac:ClassifiedTaxCategory>
    </cac:Item>
    <cac:Price><cbc:PriceAmount currencyID="EUR">0.40</cbc:PriceAmount></cac:Price>
  </cac:CreditNoteLine>
</CreditNote>
`
