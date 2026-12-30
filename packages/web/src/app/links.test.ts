import { defaultLetterPaperLayout, workingInParameter } from '@opengewerk/domain'
import { workIn } from '@opengewerk/platform-web/sync'
import { afterEach, describe, expect, it } from 'vitest'

import { acceptanceRequestAddress } from '../office/screens/acceptance.js'
import { applianceReportAddress } from '../office/screens/appliances.js'
import { handoverAddress, pvPlanAddress } from '../office/screens/pv-documents.js'
import { inspectionReportAddress } from '../office/screens/sites.js'
import { pdfAddress, xrechnungAddress, zugferdAddress } from '../session/documents.js'
import { fundingPapersAddress } from '../session/funding-programs.js'
import {
  gridApplicationAddress,
  gridCompletionAddress,
  marketRegisterAddress,
} from '../session/grid-operators.js'
import { incomeStatementPdf } from '../session/income-statements.js'
import { instructionSheetAddress, legalGraphicAddress } from '../session/instructions.js'
import { analysisPdf } from '../session/monthly-analyses.js'
import { logoAddress, paperAddress } from '../session/letterhead.js'
import { payrollFileAddress } from '../session/payroll.js'
import { callInstructionsAddress } from '../session/service-calls.js'
import { defectReportAddress } from './defects.js'
import { circuitChartAddress } from './electrical.js'
import { labelPdfAddress } from './installation-labels.js'
import { protocolPdfAddress } from './protocols.js'

/**
 * Every file of the server a screen of this application links to, with what
 * else its address may carry. Those of the foundation are held beside `linkTo`.
 */
const links: Readonly<Record<string, () => string>> = {
  'a document': () => pdfAddress('b-1'),
  'its XRechnung': () => xrechnungAddress('b-1'),
  'its ZUGFeRD': () => zugferdAddress('b-1'),
  'its instruction': () => instructionSheetAddress('b-1', 0),
  'the logo on the letterhead': () => logoAddress(2_048),
  'the letter paper': () =>
    paperAddress('draft', {
      sha256: 'a'.repeat(64),
      mediaType: 'image/png',
      sizeBytes: 2_048,
      layout: defaultLetterPaperLayout,
    }),
  'a picture of an instruction': () => legalGraphicAddress('muster.svg'),
  'the income statement': () => incomeStatementPdf(2026),
  'the monthly analysis': () => analysisPdf('2026-11'),
  'a file for the payroll': () => payrollFileAddress('2026-11', 'lohn.csv', '2026-12-01T08:00:00Z'),
  'a protocol': () => protocolPdfAddress('p-1'),
  'the defects of a job': () => defectReportAddress('a-1'),
  'the request to accept it': () => acceptanceRequestAddress('a-1', '2026-12-31'),
  'its instructions': () => callInstructionsAddress('a-1'),
  'the instructions of a request': () => callInstructionsAddress('a-1', 'r-1'),
  'the appliances of a site': () => applianceReportAddress('o-1'),
  'the test of its installation': () => inspectionReportAddress('o-1'),
  'the chart of every board': () => circuitChartAddress('i-1'),
  'the chart of one board': () => circuitChartAddress('i-1', 'v-1'),
  'a label': () => labelPdfAddress('i-1', 'e-1', 'sheet', 2, 3),
  'the papers of a funding program': () => fundingPapersAddress('i-1', 'f-1'),
  'the application to the grid operator': () => gridApplicationAddress('i-1'),
  'the completion': () => gridCompletionAddress('i-1'),
  'the help for the register': () => marketRegisterAddress('i-1'),
  'the plan of a PV system': () => pvPlanAddress('i-1'),
  'the folder of a handover': () => handoverAddress('i-1', 'u-1'),
}

afterEach(() => {
  workIn(null)
})

describe('a link to a file of the server', () => {
  it.each(Object.entries(links))('names the tenant of the page: %s', (_, address) => {
    const plain = new URL(address(), 'http://localhost')

    expect(plain.searchParams.has(workingInParameter)).toBe(false)
    workIn('t-1')

    const named = new URL(address(), 'http://localhost')

    expect(named.pathname).toBe(plain.pathname)
    expect([...named.searchParams]).toEqual([...plain.searchParams, [workingInParameter, 't-1']])
  })
})
