/**
 * Statements as a bank writes them (#333), for the tests and the preview:
 * CAMT.053 in version 8, which the German banks write since November 2025,
 * or in version 2 from before.
 */

export interface CamtEntry {
  readonly on: string
  /** The day of its value, where it is not that of the booking. */
  readonly valueOn?: string
  /** Below nothing where money went out. */
  readonly cents: number
  readonly name?: string
  readonly iban?: string
  readonly purpose?: string
  readonly status?: string
  readonly currency?: string
  /** The bank's own number for it. */
  readonly reference?: string
  /** The one its details name, which a bank may leave empty. */
  readonly ownReference?: string
  /** The single transfers of a batch, each with its own amount. */
  readonly parts?: readonly Pick<CamtEntry, 'cents' | 'name' | 'purpose' | 'currency'>[]
  /** The account of the statement, where money came back and the parties are those of what it undoes. */
  readonly returnedTo?: string
}

const escaped = (text: string): string =>
  text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')

const amountOf = (cents: number): string => (Math.abs(cents) / 100).toFixed(2)

function details(
  entry: Pick<
    CamtEntry,
    'cents' | 'name' | 'iban' | 'purpose' | 'ownReference' | 'currency' | 'returnedTo'
  >,
  version: 2 | 8,
  own: boolean,
): string {
  const back = entry.returnedTo !== undefined
  const [role, business] = entry.cents > 0 !== back ? ['Dbtr', 'Cdtr'] : ['Cdtr', 'Dbtr']
  const side = entry.cents > 0 ? 'CRDT' : 'DBIT'
  const name = `<Nm>${escaped(entry.name ?? '')}</Nm>`
  const amount = `<Amt Ccy="${entry.currency ?? 'EUR'}">${amountOf(entry.cents)}</Amt>`

  return (
    '<TxDtls>' +
    (own && version === 8 ? `${amount}<CdtDbtInd>${side}</CdtDbtInd>` : '') +
    (own && version === 2 ? `<AmtDtls><TxAmt>${amount}</TxAmt></AmtDtls>` : '') +
    (entry.ownReference === undefined
      ? ''
      : `<Refs><AcctSvcrRef>${escaped(entry.ownReference)}</AcctSvcrRef></Refs>`) +
    (entry.name === undefined && entry.iban === undefined
      ? ''
      : '<RltdPties>' +
        (back
          ? `<${business}><Nm>Elektro Nord GmbH</Nm></${business}>` +
            `<${business}Acct><Id><IBAN>${entry.returnedTo ?? ''}</IBAN></Id></${business}Acct>`
          : '') +
        (entry.name === undefined
          ? ''
          : `<${role}>${version === 8 ? `<Pty>${name}</Pty>` : name}</${role}>`) +
        (entry.iban === undefined
          ? ''
          : `<${role}Acct><Id><IBAN>${entry.iban}</IBAN></Id></${role}Acct>`) +
        '</RltdPties>') +
    (entry.purpose === undefined
      ? ''
      : `<RmtInf>${(entry.purpose.match(/.{1,35}/gsu) ?? [])
          .map((line) => `<Ustrd>${escaped(line)}</Ustrd>`)
          .join('')}</RmtInf>`) +
    '</TxDtls>'
  )
}

export interface CamtChange {
  readonly version?: 2 | 8
  readonly bank?: string
  readonly report?: boolean
  /** What was on the account before the entries and after them. */
  readonly balances?: { readonly openingCents: number; readonly closingCents: number }
  readonly messageId?: string
  /** When the bank made the file, and the statement in it. */
  readonly madeAt?: string
  readonly statementMadeAt?: string
  /** What the declaration of the XML puts around its values. */
  readonly quote?: '"' | "'"
}

function balance(kind: 'OPBD' | 'CLBD', cents: number, on: string | undefined): string {
  return (
    `<Bal><Tp><CdOrPrtry><Cd>${kind}</Cd></CdOrPrtry></Tp>` +
    `<Amt Ccy="EUR">${amountOf(cents)}</Amt>` +
    `<CdtDbtInd>${cents < 0 ? 'DBIT' : 'CRDT'}</CdtDbtInd>` +
    `${on === undefined ? '' : `<Dt><Dt>${on}</Dt></Dt>`}</Bal>`
  )
}

/** The XML of one statement over an account. */
export function camtStatement(
  iban: string,
  entries: readonly CamtEntry[],
  change: CamtChange = {},
): string {
  const version = change.version ?? 8
  const kind = change.report === true ? '052' : '053'
  const [outer, inner] =
    change.report === true ? ['BkToCstmrAcctRpt', 'Rpt'] : ['BkToCstmrStmt', 'Stmt']
  const made = (at?: string) => (at === undefined ? '' : `<CreDtTm>${at}</CreDtTm>`)
  const rows = entries.map((entry) => {
    const status = entry.status ?? 'BOOK'

    return (
      '<Ntry>' +
      `<Amt Ccy="${entry.currency ?? 'EUR'}">${amountOf(entry.cents)}</Amt>` +
      `<CdtDbtInd>${entry.cents > 0 ? 'CRDT' : 'DBIT'}</CdtDbtInd>` +
      `<Sts>${version === 8 ? `<Cd>${status}</Cd>` : status}</Sts>` +
      `<BookgDt><Dt>${entry.on}</Dt></BookgDt><ValDt><Dt>${entry.valueOn ?? entry.on}</Dt></ValDt>` +
      (entry.reference === undefined
        ? ''
        : `<AcctSvcrRef>${escaped(entry.reference)}</AcctSvcrRef>`) +
      `<NtryDtls>${(entry.parts ?? [entry])
        .map((part) => details(part, version, entry.parts !== undefined))
        .join('')}</NtryDtls>` +
      '<AddtlNtryInf>Buchung der Bank</AddtlNtryInf>' +
      '</Ntry>'
    )
  })

  const { balances, messageId = 'M-1', quote = '"' } = change
  const days = entries.map(({ on }) => on).sort()

  return (
    `<?xml version=${quote}1.0${quote} encoding=${quote}UTF-8${quote}?>` +
    `<Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.${kind}.001.0${String(version)}">` +
    `<${outer}><GrpHdr><MsgId>${escaped(messageId)}</MsgId>${made(change.madeAt)}</GrpHdr>` +
    `<${inner}><Id>A-1</Id>${made(change.statementMadeAt)}` +
    `<Acct><Id><IBAN>${iban}</IBAN></Id><Ccy>EUR</Ccy>` +
    `<Svcr><FinInstnId><Nm>${escaped(change.bank ?? 'Volksbank Musterstadt')}</Nm></FinInstnId></Svcr></Acct>` +
    (balances === undefined
      ? ''
      : balance('OPBD', balances.openingCents, days[0]) +
        balance('CLBD', balances.closingCents, days.at(-1))) +
    `${rows.join('')}</${inner}></${outer}></Document>`
  )
}
