import {
  InstanceLegalTextsScreen,
  InstanceLogScreen,
  InstanceMeasuresScreen,
  InstanceOperatorsScreen,
  InstanceSettingsScreen,
  InstanceTenantsScreen,
  InstanceUpdateScreen,
} from '@opengewerk/platform-web/instance'
import { AuditLogScreen, SettingsScreen, SyncScreen } from '@opengewerk/platform-web/office'
import {
  createRootRoute,
  createRoute,
  createRouter,
  lazyRouteComponent,
  Outlet,
} from '@tanstack/react-router'

import { anewForEachRecord, staysForEachRecord } from '../app/anew.js'
import { InstanceShell } from './instance/shell.js'
import { OfficeShell } from './shell.js'
import { BackupScreen } from './screens/backup.js'
import {
  CustomerList,
  CustomerScreen,
  EditCustomerScreen,
  NewCustomerScreen,
} from './screens/customers.js'

/**
 * The screens that come when somebody opens them, not with the first page
 * (#831). The first bundle holds the shell and the list of customers, the
 * first page, with what that list takes along; every other screen is a part
 * of its own. Until then every screen came with the first page, and with the
 * defects of #311 the office went past its budget. The service worker holds
 * every part from the first visit on, so a screen opens without a network as
 * well, and the router waits for the part before it draws the screen.
 */
const screens = {
  account: () => import('./screens/account.js'),
  help: () => import('./screens/help.js'),
  manual: () => import('./instance/manual.js'),
  articles: () => import('./screens/articles.js'),
  deadlineSettings: () => import('./screens/deadline-settings.js'),
  deadlines: () => import('./screens/deadlines.js'),
  documentList: () => import('./screens/document-list.js'),
  documents: () => import('./screens/documents.js'),
  installations: () => import('./screens/installations.js'),
  appliances: () => import('./screens/appliances.js'),
  labelLanding: () => import('./screens/label-landing.js'),
  instructions: () => import('./screens/instructions.js'),
  jobs: () => import('./screens/jobs.js'),
  serviceCall: () => import('./screens/service-call.js'),
  emergencySurcharges: () => import('./screens/emergency-surcharges.js'),
  wageSupplements: () => import('./screens/wage-supplements.js'),
  payrollSettings: () => import('./screens/payroll-settings.js'),
  procedures: () => import('./screens/procedure-documentation.js'),
  bank: () => import('./screens/bank.js'),
  books: () => import('./screens/books.js'),
  taxAudits: () => import('./screens/tax-audits.js'),
  inquiries: () => import('./screens/inquiries.js'),
  wages: () => import('./screens/wages.js'),
  onCall: () => import('./screens/on-call.js'),
  chart: () => import('./screens/chart.js'),
  journal: () => import('./screens/journal.js'),
  vatReturns: () => import('./screens/vat-returns.js'),
  incomeStatements: () => import('./screens/income-statements.js'),
  monthlyAnalysis: () => import('./screens/monthly-analysis.js'),
  openItems: () => import('./screens/open-items.js'),
  cashBook: () => import('./screens/cash-book.js'),
  incomingInvoice: () => import('./screens/incoming-invoice.js'),
  incomingInvoiceForm: () => import('./screens/incoming-invoice-form.js'),
  incomingInvoices: () => import('./screens/incoming-invoices.js'),
  receivedInvoice: () => import('./screens/received-invoice.js'),
  receivedInvoices: () => import('./screens/received-invoices.js'),
  dunning: () => import('./screens/dunning.js'),
  dunningLevels: () => import('./screens/dunning-levels.js'),
  letterhead: () => import('./screens/letterhead.js'),
  numberRanges: () => import('./screens/number-ranges.js'),
  markupSetting: () => import('./screens/markup-setting.js'),
  paymentTerm: () => import('./screens/payment-term.js'),
  planning: () => import('./screens/planning.js'),
  tags: () => import('./screens/tags.js'),
  protocols: () => import('./screens/protocols.js'),
  defects: () => import('./screens/defects.js'),
  reportFields: () => import('./screens/report-fields.js'),
  sites: () => import('./screens/sites.js'),
  staff: () => import('./screens/staff.js'),
  suppliers: () => import('./screens/suppliers.js'),
  imports: () => import('./screens/imports.js'),
  stock: () => import('./screens/stock.js'),
  people: () => import('./screens/people.js'),
  structure: () => import('./screens/structure.js'),
  pvStructure: () => import('./screens/pv-structure.js'),
  tasks: () => import('./screens/tasks.js'),
  absences: () => import('./screens/absences.js'),
  holidays: () => import('./screens/holidays.js'),
  privacy: () => import('./screens/privacy.js'),
  privacyDocuments: () => import('./screens/privacy-documents.js'),
  mailSettings: () => import('./screens/mail-settings.js'),
  invoiceMailbox: () => import('./screens/invoice-mailbox.js'),
  dataImport: () => import('./screens/data-import.js'),
  taxFirms: () => import('./screens/tax-firms.js'),
  taxes: () => import('./screens/taxes.js'),
  textSnippets: () => import('./screens/text-snippets.js'),
  gridOperators: () => import('./screens/grid-operators.js'),
  fundingPrograms: () => import('./screens/funding-programs.js'),
  maintenanceContracts: () => import('./screens/maintenance-contracts.js'),
  prospects: () => import('./screens/prospects.js'),
  pipeline: () => import('./screens/pipeline.js'),
  time: () => import('./screens/time.js'),
}

const AccountScreen = lazyRouteComponent(screens.account, 'AccountScreen')
const HelpScreen = lazyRouteComponent(screens.help, 'HelpScreen')
const GuideScreen = lazyRouteComponent(screens.help, 'GuideScreen')
const NewsScreen = lazyRouteComponent(screens.help, 'NewsScreen')
const ManualScreen = lazyRouteComponent(screens.manual, 'ManualScreen')
const ManualChapterScreen = lazyRouteComponent(screens.manual, 'ManualChapterScreen')
const ArticleListScreen = lazyRouteComponent(screens.articles, 'ArticleListScreen')
const ArticleScreen = lazyRouteComponent(screens.articles, 'ArticleScreen')
const EditArticleScreen = lazyRouteComponent(screens.articles, 'EditArticleScreen')
const NewArticleScreen = lazyRouteComponent(screens.articles, 'NewArticleScreen')
const DeadlineSettingsScreen = lazyRouteComponent(
  screens.deadlineSettings,
  'DeadlineSettingsScreen',
)
const DeadlineListScreen = lazyRouteComponent(screens.deadlines, 'DeadlineListScreen')
const DocumentList = lazyRouteComponent(screens.documentList, 'DocumentList')
const DocumentScreen = lazyRouteComponent(screens.documents, 'DocumentScreen')
const InstallationList = lazyRouteComponent(screens.installations, 'InstallationList')
const InstallationScreen = lazyRouteComponent(screens.installations, 'InstallationScreen')
const ApplianceRegisterScreen = lazyRouteComponent(screens.appliances, 'ApplianceRegisterScreen')
const ApplianceScreen = lazyRouteComponent(screens.appliances, 'ApplianceScreen')
const NewApplianceScreen = lazyRouteComponent(screens.appliances, 'NewApplianceScreen')
const LabelLandingScreen = lazyRouteComponent(screens.labelLanding, 'LabelLandingScreen')
const InstructionsScreen = lazyRouteComponent(screens.instructions, 'InstructionsScreen')
const JobList = lazyRouteComponent(screens.jobs, 'JobList')
const JobScreen = lazyRouteComponent(screens.jobs, 'JobScreen')
const NewServiceCallScreen = lazyRouteComponent(screens.serviceCall, 'NewServiceCallScreen')
const EmergencySurchargesScreen = lazyRouteComponent(
  screens.emergencySurcharges,
  'EmergencySurchargesScreen',
)
const OnCallScreen = lazyRouteComponent(screens.onCall, 'OnCallScreen')
const LetterheadScreen = lazyRouteComponent(screens.letterhead, 'LetterheadScreen')
const NumberRangesScreen = lazyRouteComponent(screens.numberRanges, 'NumberRangesScreen')
const MarkupSettingScreen = lazyRouteComponent(screens.markupSetting, 'MarkupSettingScreen')
const PaymentTermScreen = lazyRouteComponent(screens.paymentTerm, 'PaymentTermScreen')
const DunningLevelsScreen = lazyRouteComponent(screens.dunningLevels, 'DunningLevelsScreen')
const PlanningScreen = lazyRouteComponent(screens.planning, 'PlanningScreen')
const TagsScreen = lazyRouteComponent(screens.tags, 'TagsScreen')
const ProtocolScreen = lazyRouteComponent(screens.protocols, 'ProtocolScreen')
const DefectScreen = lazyRouteComponent(screens.defects, 'DefectScreen')
const ReportFieldsScreen = lazyRouteComponent(screens.reportFields, 'ReportFieldsScreen')
const SiteList = lazyRouteComponent(screens.sites, 'SiteList')
const SiteScreen = lazyRouteComponent(screens.sites, 'SiteScreen')
const StaffScreen = lazyRouteComponent(screens.staff, 'StaffScreen')
const EditSupplierScreen = lazyRouteComponent(screens.suppliers, 'EditSupplierScreen')
const NewSupplierScreen = lazyRouteComponent(screens.suppliers, 'NewSupplierScreen')
const SupplierList = lazyRouteComponent(screens.suppliers, 'SupplierList')
const SupplierScreen = lazyRouteComponent(screens.suppliers, 'SupplierScreen')
const ImportScreen = lazyRouteComponent(screens.imports, 'ImportScreen')
const NewImportScreen = lazyRouteComponent(screens.imports, 'NewImportScreen')
const StockList = lazyRouteComponent(screens.stock, 'StockList')
const StockStoreScreen = lazyRouteComponent(screens.stock, 'StockStoreScreen')
const NewPersonFileScreen = lazyRouteComponent(screens.people, 'NewPersonFileScreen')
const PeopleList = lazyRouteComponent(screens.people, 'PeopleList')
const PersonFileScreen = lazyRouteComponent(screens.people, 'PersonFileScreen')
const BoardScreen = lazyRouteComponent(screens.structure, 'BoardScreen')
const CircuitScreen = lazyRouteComponent(screens.structure, 'CircuitScreen')
const InverterScreen = lazyRouteComponent(screens.pvStructure, 'InverterScreen')
const PvStringScreen = lazyRouteComponent(screens.pvStructure, 'PvStringScreen')
const TaskListScreen = lazyRouteComponent(screens.tasks, 'TaskListScreen')
const AbsencePersonScreen = lazyRouteComponent(screens.absences, 'AbsencePersonScreen')
const AbsencesScreen = lazyRouteComponent(screens.absences, 'AbsencesScreen')
const HolidaysScreen = lazyRouteComponent(screens.holidays, 'HolidaysScreen')
const PrivacyScreen = lazyRouteComponent(screens.privacy, 'PrivacyScreen')
const ProcessingRecordScreen = lazyRouteComponent(
  screens.privacyDocuments,
  'ProcessingRecordScreen',
)
const MailSettingsScreen = lazyRouteComponent(screens.mailSettings, 'MailSettingsScreen')
const InvoiceMailboxScreen = lazyRouteComponent(screens.invoiceMailbox, 'InvoiceMailboxScreen')
const DataImportScreen = lazyRouteComponent(screens.dataImport, 'DataImportScreen')
const TaxFirmsScreen = lazyRouteComponent(screens.taxFirms, 'TaxFirmsScreen')
const TaxScreen = lazyRouteComponent(screens.taxes, 'TaxScreen')
const ChartScreen = lazyRouteComponent(screens.chart, 'ChartScreen')
const JournalScreen = lazyRouteComponent(screens.journal, 'JournalScreen')
const IncomeStatementScreen = lazyRouteComponent(screens.incomeStatements, 'IncomeStatementScreen')
const WageSupplementsScreen = lazyRouteComponent(screens.wageSupplements, 'WageSupplementsScreen')
const WagesScreen = lazyRouteComponent(screens.wages, 'WagesScreen')
const BankScreen = lazyRouteComponent(screens.bank, 'BankScreen')
const InquiriesScreen = lazyRouteComponent(screens.inquiries, 'InquiriesScreen')
const TaxAuditsScreen = lazyRouteComponent(screens.taxAudits, 'TaxAuditsScreen')
const AuditDataScreen = lazyRouteComponent(screens.taxAudits, 'AuditDataScreen')
const AccessLogScreen = lazyRouteComponent(screens.books, 'AccessLogScreen')
const ProcedureDocumentationScreen = lazyRouteComponent(
  screens.procedures,
  'ProcedureDocumentationScreen',
)
const PayrollSettingsScreen = lazyRouteComponent(screens.payrollSettings, 'PayrollSettingsScreen')
const MonthlyAnalysisScreen = lazyRouteComponent(screens.monthlyAnalysis, 'MonthlyAnalysisScreen')
const VatReturnsScreen = lazyRouteComponent(screens.vatReturns, 'VatReturnsScreen')
const VatReturnScreen = lazyRouteComponent(screens.vatReturns, 'VatReturnScreen')
const OpenItemsScreen = lazyRouteComponent(screens.openItems, 'OpenItemsScreen')
const CashBookScreen = lazyRouteComponent(screens.cashBook, 'CashBookScreen')
const IncomingInvoicesScreen = lazyRouteComponent(
  screens.incomingInvoices,
  'IncomingInvoicesScreen',
)
const IncomingInvoiceScreen = lazyRouteComponent(screens.incomingInvoice, 'IncomingInvoiceScreen')
const NewIncomingInvoiceScreen = lazyRouteComponent(
  screens.incomingInvoiceForm,
  'NewIncomingInvoiceScreen',
)
const EditIncomingInvoiceScreen = lazyRouteComponent(
  screens.incomingInvoiceForm,
  'EditIncomingInvoiceScreen',
)
const ReceivedInvoiceList = lazyRouteComponent(screens.receivedInvoices, 'ReceivedInvoiceList')
const ReceivedInvoiceScreen = lazyRouteComponent(screens.receivedInvoice, 'ReceivedInvoiceScreen')
const DunningScreen = lazyRouteComponent(screens.dunning, 'DunningScreen')
const TextSnippetScreen = lazyRouteComponent(screens.textSnippets, 'TextSnippetScreen')
const GridOperatorList = lazyRouteComponent(screens.gridOperators, 'GridOperatorList')
const GridOperatorScreen = lazyRouteComponent(screens.gridOperators, 'GridOperatorScreen')
const NewGridOperatorScreen = lazyRouteComponent(screens.gridOperators, 'NewGridOperatorScreen')
const FundingProgramList = lazyRouteComponent(screens.fundingPrograms, 'FundingProgramList')
const ProspectList = lazyRouteComponent(screens.prospects, 'ProspectList')
const ProspectScreen = lazyRouteComponent(screens.prospects, 'ProspectScreen')
const NewProspectScreen = lazyRouteComponent(screens.prospects, 'NewProspectScreen')
const EditProspectScreen = lazyRouteComponent(screens.prospects, 'EditProspectScreen')
const SalesScreen = lazyRouteComponent(screens.pipeline, 'SalesScreen')
const MaintenanceContractList = lazyRouteComponent(
  screens.maintenanceContracts,
  'MaintenanceContractList',
)
const MaintenanceContractScreen = lazyRouteComponent(
  screens.maintenanceContracts,
  'MaintenanceContractScreen',
)
const NewMaintenanceContractScreen = lazyRouteComponent(
  screens.maintenanceContracts,
  'NewMaintenanceContractScreen',
)
const EditMaintenanceContractScreen = lazyRouteComponent(
  screens.maintenanceContracts,
  'EditMaintenanceContractScreen',
)
const FundingProgramScreen = lazyRouteComponent(screens.fundingPrograms, 'FundingProgramScreen')
const NewFundingProgramScreen = lazyRouteComponent(
  screens.fundingPrograms,
  'NewFundingProgramScreen',
)
const TimeScreen = lazyRouteComponent(screens.time, 'TimeScreen')

/**
 * The routes of the office, written out rather than generated from file names.
 *
 * Two reasons. The tree is small enough to read in one screen, and generated
 * routing needs a plugin that writes a file into the repository, which is one
 * more thing that can be out of date in a checkout.
 *
 * The paths are German because the address bar is something a person reads.
 * The parameters are not: `$customerId` is an identifier in the code and never
 * appears in a URL, only its value does.
 *
 * The settings all live under `/einstellungen`, so that the one entry in the
 * navigation stays lit on every one of them. They are routes side by side and
 * not nested, because none of them shares a frame with the others.
 *
 * Two frames under the root: the office of the business, and since #188 the
 * area of the instance under `/instanz`, with a navigation and a header of
 * its own, because nothing in it belongs to a business.
 */
const root = createRootRoute({ component: Outlet })

const office = createRoute({ getParentRoute: () => root, id: 'office', component: OfficeShell })

const instance = createRoute({
  getParentRoute: () => root,
  path: '/instanz',
  component: InstanceShell,
})

const instanceRoutes = [
  createRoute({ getParentRoute: () => instance, path: '/', component: InstanceTenantsScreen }),
  createRoute({
    getParentRoute: () => instance,
    path: '/einstellungen',
    component: InstanceSettingsScreen,
  }),
  createRoute({
    getParentRoute: () => instance,
    path: '/aktualisierung',
    component: InstanceUpdateScreen,
  }),
  createRoute({
    getParentRoute: () => instance,
    path: '/massnahmen',
    component: InstanceMeasuresScreen,
  }),
  createRoute({
    getParentRoute: () => instance,
    path: '/betreiber',
    component: InstanceOperatorsScreen,
  }),
  createRoute({
    getParentRoute: () => instance,
    path: '/rechtstexte',
    component: InstanceLegalTextsScreen,
  }),
  createRoute({ getParentRoute: () => instance, path: '/protokoll', component: InstanceLogScreen }),
  // The manual for whoever runs the instance (#269).
  createRoute({ getParentRoute: () => instance, path: '/handbuch', component: ManualScreen }),
  createRoute({
    getParentRoute: () => instance,
    path: '/handbuch/$chapter',
    component: ManualChapterScreen,
  }),
]

const routes = [
  createRoute({ getParentRoute: () => office, path: '/', component: CustomerList }),
  // A path of its own for a new customer, as the board "Neuer Kunde" draws a
  // screen of its own; a fixed segment wins over the parameter beside it.
  createRoute({ getParentRoute: () => office, path: '/kunden/neu', component: NewCustomerScreen }),
  createRoute({
    getParentRoute: () => office,
    path: '/kunden/$customerId',
    component: CustomerScreen,
  }),
  createRoute({
    getParentRoute: () => office,
    path: '/kunden/$customerId/bearbeiten',
    component: EditCustomerScreen,
  }),
  // Sites and installations have lists of their own, as the boards "Objekte"
  // and "Anlagen" draw them (#219).
  createRoute({ getParentRoute: () => office, path: '/objekte', component: SiteList }),
  createRoute({ getParentRoute: () => office, path: '/objekte/$siteId', component: SiteScreen }),
  // The register of appliances of a site and an appliance with its protocols (#303).
  createRoute({
    getParentRoute: () => office,
    path: '/objekte/$siteId/geraete',
    component: ApplianceRegisterScreen,
  }),
  createRoute({
    getParentRoute: () => office,
    path: '/objekte/$siteId/geraete/neu',
    component: NewApplianceScreen,
  }),
  createRoute({
    getParentRoute: () => office,
    path: '/geraete/$applianceId',
    component: ApplianceScreen,
  }),
  createRoute({ getParentRoute: () => office, path: '/anlagen', component: InstallationList }),
  createRoute({
    getParentRoute: () => office,
    path: '/anlagen/$installationId',
    component: InstallationScreen,
  }),
  // The address on a QR label (#308), which a phone's camera opens here.
  createRoute({ getParentRoute: () => office, path: '/a/$code', component: LabelLandingScreen }),
  // The structure of an installation stays beside its tree, which is gone through
  // part by part.
  createRoute({
    getParentRoute: () => office,
    path: '/verteiler/$boardId',
    component: BoardScreen,
    remountDeps: staysForEachRecord,
  }),
  createRoute({
    getParentRoute: () => office,
    path: '/stromkreise/$circuitId',
    component: CircuitScreen,
    remountDeps: staysForEachRecord,
  }),
  createRoute({
    getParentRoute: () => office,
    path: '/wechselrichter/$inverterId',
    component: InverterScreen,
    remountDeps: staysForEachRecord,
  }),
  createRoute({
    getParentRoute: () => office,
    path: '/strings/$stringId',
    component: PvStringScreen,
    remountDeps: staysForEachRecord,
  }),
  createRoute({
    getParentRoute: () => office,
    path: '/pruefprotokolle/$recordId',
    component: ProtocolScreen,
  }),
  // A defect or complaint (#311), at its job or its installation.
  createRoute({
    getParentRoute: () => office,
    path: '/maengel/$defectId',
    component: DefectScreen,
  }),
  createRoute({ getParentRoute: () => office, path: '/auftraege', component: JobList }),
  createRoute({
    getParentRoute: () => office,
    path: '/auftraege/service',
    component: NewServiceCallScreen,
  }),
  createRoute({ getParentRoute: () => office, path: '/plantafel', component: PlanningScreen }),
  createRoute({
    getParentRoute: () => office,
    path: '/plantafel/bereitschaft',
    component: OnCallScreen,
  }),
  createRoute({ getParentRoute: () => office, path: '/auftraege/$jobId', component: JobScreen }),
  createRoute({ getParentRoute: () => office, path: '/aufgaben', component: TaskListScreen }),
  createRoute({ getParentRoute: () => office, path: '/fristen', component: DeadlineListScreen }),
  createRoute({ getParentRoute: () => office, path: '/zeiten', component: TimeScreen }),
  // The catalogue and who sells it (#296). A new one and a change each have a
  // page of their own, as for a customer.
  createRoute({ getParentRoute: () => office, path: '/artikel', component: ArticleListScreen }),
  createRoute({ getParentRoute: () => office, path: '/artikel/neu', component: NewArticleScreen }),
  createRoute({
    getParentRoute: () => office,
    path: '/artikel/$articleId',
    component: ArticleScreen,
  }),
  createRoute({
    getParentRoute: () => office,
    path: '/artikel/$articleId/bearbeiten',
    component: EditArticleScreen,
  }),
  createRoute({ getParentRoute: () => office, path: '/lieferanten', component: SupplierList }),
  // The stores and their stock (#298), on the screens of the foundation.
  createRoute({ getParentRoute: () => office, path: '/lager', component: StockList }),
  createRoute({
    getParentRoute: () => office,
    path: '/lager/$storeId',
    component: StockStoreScreen,
  }),
  // The files of the people (#287), on the screens of the foundation. The new
  // one before the one with an id, as with the suppliers.
  createRoute({ getParentRoute: () => office, path: '/mitarbeiter', component: PeopleList }),
  createRoute({
    getParentRoute: () => office,
    path: '/mitarbeiter/neu',
    component: NewPersonFileScreen,
  }),
  createRoute({
    getParentRoute: () => office,
    path: '/mitarbeiter/$personId',
    component: PersonFileScreen,
  }),
  // Leave and sickness (#288), for whoever keeps absences.
  createRoute({ getParentRoute: () => office, path: '/abwesenheiten', component: AbsencesScreen }),
  // The journal (#321), for whoever reads it; the server's path is /journal.
  createRoute({ getParentRoute: () => office, path: '/buchungen', component: JournalScreen }),
  // The VAT returns (#342), for whoever reads the journal; the server's path is /vat-returns.
  createRoute({ getParentRoute: () => office, path: '/umsatzsteuer', component: VatReturnsScreen }),
  // The profit as receipts less expenses (#341); the server's path is /income-statements.
  createRoute({ getParentRoute: () => office, path: '/euer', component: IncomeStatementScreen }),
  // The bank account (#333); the server's path is /bank.
  createRoute({ getParentRoute: () => office, path: '/bankkonto', component: BankScreen }),
  // The questions about documents (#326), and for the owner what was shown to
  // the tax adviser; the server's paths are /inquiries and /access-log.
  createRoute({ getParentRoute: () => office, path: '/rueckfragen', component: InquiriesScreen }),
  // The audit of the tax office (#345): set up, and read by the auditor; the
  // server's paths are /tax-audits and /tax-audit-data.
  createRoute({
    getParentRoute: () => office,
    path: '/betriebspruefung',
    component: TaxAuditsScreen,
  }),
  createRoute({
    getParentRoute: () => office,
    path: '/pruefungsdaten',
    component: AuditDataScreen,
  }),
  createRoute({
    getParentRoute: () => office,
    path: '/einstellungen/steuerberater',
    component: TaxFirmsScreen,
  }),
  createRoute({
    getParentRoute: () => office,
    path: '/einstellungen/import',
    component: DataImportScreen,
  }),
  createRoute({
    getParentRoute: () => office,
    path: '/einstellungen/rechnungspostfach',
    component: InvoiceMailboxScreen,
  }),
  createRoute({
    getParentRoute: () => office,
    path: '/einstellungen/zugriffe',
    component: AccessLogScreen,
  }),
  createRoute({
    getParentRoute: () => office,
    path: '/einstellungen/verfahrensdokumentation',
    component: ProcedureDocumentationScreen,
  }),
  // The wages of a month (#347); the server's path is /wages.
  createRoute({ getParentRoute: () => office, path: '/lohn', component: WagesScreen }),
  // The monthly business analysis (#343); the server's path is /monthly-analyses.
  createRoute({ getParentRoute: () => office, path: '/bwa', component: MonthlyAnalysisScreen }),
  createRoute({
    getParentRoute: () => office,
    path: '/umsatzsteuer/$period',
    component: VatReturnScreen,
  }),
  // The open items (#327), for whoever reads payments; the server's path is /payments.
  createRoute({ getParentRoute: () => office, path: '/offene-posten', component: OpenItemsScreen }),
  createRoute({ getParentRoute: () => office, path: '/kassenbuch', component: CashBookScreen }),
  // What the business owes its suppliers (#338); the server's path is /incoming-invoices.
  createRoute({
    getParentRoute: () => office,
    path: '/eingangsrechnungen',
    component: IncomingInvoicesScreen,
  }),
  createRoute({
    getParentRoute: () => office,
    path: '/eingangsrechnungen/neu',
    component: NewIncomingInvoiceScreen,
  }),
  createRoute({
    getParentRoute: () => office,
    path: '/eingangsrechnungen/$invoiceId',
    component: IncomingInvoiceScreen,
  }),
  createRoute({
    getParentRoute: () => office,
    path: '/eingangsrechnungen/$invoiceId/bearbeiten',
    component: EditIncomingInvoiceScreen,
  }),
  // The e-invoices the business received (#337); the server's path is /received-invoices.
  createRoute({
    getParentRoute: () => office,
    path: '/e-rechnungen',
    component: ReceivedInvoiceList,
  }),
  createRoute({
    getParentRoute: () => office,
    path: '/e-rechnungen/$invoiceId',
    component: ReceivedInvoiceScreen,
  }),
  createRoute({ getParentRoute: () => office, path: '/mahnwesen', component: DunningScreen }),
  createRoute({
    getParentRoute: () => office,
    path: '/abwesenheiten/$personId',
    component: AbsencePersonScreen,
  }),
  createRoute({
    getParentRoute: () => office,
    path: '/lieferanten/neu',
    component: NewSupplierScreen,
  }),
  createRoute({
    getParentRoute: () => office,
    path: '/lieferanten/$supplierId',
    component: SupplierScreen,
  }),
  createRoute({
    getParentRoute: () => office,
    path: '/lieferanten/$supplierId/bearbeiten',
    component: EditSupplierScreen,
  }),
  // An import from DATANORM (#297): the files of a delivery, then one import.
  createRoute({
    getParentRoute: () => office,
    path: '/lieferanten/$supplierId/import',
    component: NewImportScreen,
  }),
  createRoute({
    getParentRoute: () => office,
    path: '/lieferanten/$supplierId/import/$importId',
    component: ImportScreen,
  }),
  createRoute({ getParentRoute: () => office, path: '/belege', component: DocumentList }),
  createRoute({
    getParentRoute: () => office,
    path: '/belege/$documentId',
    component: DocumentScreen,
  }),
  createRoute({
    getParentRoute: () => office,
    path: '/textbausteine',
    component: TextSnippetScreen,
  }),
  // The grid operators (#306), the new one before the one with an id.
  createRoute({
    getParentRoute: () => office,
    path: '/netzbetreiber',
    component: GridOperatorList,
  }),
  createRoute({
    getParentRoute: () => office,
    path: '/netzbetreiber/neu',
    component: NewGridOperatorScreen,
  }),
  createRoute({
    getParentRoute: () => office,
    path: '/netzbetreiber/$gridOperatorId',
    component: GridOperatorScreen,
  }),
  // The funding programmes (#307), the new one before the one with an id.
  createRoute({
    getParentRoute: () => office,
    path: '/foerderprogramme',
    component: FundingProgramList,
  }),
  createRoute({
    getParentRoute: () => office,
    path: '/foerderprogramme/neu',
    component: NewFundingProgramScreen,
  }),
  createRoute({
    getParentRoute: () => office,
    path: '/foerderprogramme/$fundingProgramId',
    component: FundingProgramScreen,
  }),
  // The pipeline and the leads (#312).
  createRoute({ getParentRoute: () => office, path: '/vertrieb', component: SalesScreen }),
  createRoute({ getParentRoute: () => office, path: '/leads', component: ProspectList }),
  createRoute({ getParentRoute: () => office, path: '/leads/neu', component: NewProspectScreen }),
  createRoute({
    getParentRoute: () => office,
    path: '/leads/$prospectId',
    component: ProspectScreen,
  }),
  createRoute({
    getParentRoute: () => office,
    path: '/leads/$prospectId/bearbeiten',
    component: EditProspectScreen,
  }),
  // The maintenance contracts (#294); a new one comes out of an issued quote.
  createRoute({
    getParentRoute: () => office,
    path: '/wartungsvertraege',
    component: MaintenanceContractList,
  }),
  createRoute({
    getParentRoute: () => office,
    path: '/wartungsvertraege/neu/$quoteId',
    component: NewMaintenanceContractScreen,
  }),
  createRoute({
    getParentRoute: () => office,
    path: '/wartungsvertraege/$contractId',
    component: MaintenanceContractScreen,
  }),
  createRoute({
    getParentRoute: () => office,
    path: '/wartungsvertraege/$contractId/bearbeiten',
    component: EditMaintenanceContractScreen,
  }),
  createRoute({ getParentRoute: () => office, path: '/konflikte', component: SyncScreen }),
  createRoute({ getParentRoute: () => office, path: '/konto', component: AccountScreen }),
  // The help (#269): the quick guides, the notes on each version and a search
  // through both and the texts of the office; the help of a single page stands
  // beside it.
  createRoute({ getParentRoute: () => office, path: '/hilfe', component: HelpScreen }),
  createRoute({ getParentRoute: () => office, path: '/hilfe/neu', component: NewsScreen }),
  createRoute({ getParentRoute: () => office, path: '/hilfe/$guide', component: GuideScreen }),
  createRoute({ getParentRoute: () => office, path: '/einstellungen', component: SettingsScreen }),
  createRoute({
    getParentRoute: () => office,
    path: '/einstellungen/briefkopf',
    component: LetterheadScreen,
  }),
  createRoute({
    getParentRoute: () => office,
    path: '/einstellungen/steuern',
    component: TaxScreen,
  }),
  createRoute({
    getParentRoute: () => office,
    path: '/einstellungen/kontenrahmen',
    component: ChartScreen,
  }),
  createRoute({
    getParentRoute: () => office,
    path: '/einstellungen/nummernkreise',
    component: NumberRangesScreen,
  }),
  createRoute({
    getParentRoute: () => office,
    path: '/einstellungen/zahlungsziel',
    component: PaymentTermScreen,
  }),
  createRoute({
    getParentRoute: () => office,
    path: '/einstellungen/mahnwesen',
    component: DunningLevelsScreen,
  }),
  createRoute({
    getParentRoute: () => office,
    path: '/einstellungen/aufschlag',
    component: MarkupSettingScreen,
  }),
  createRoute({
    getParentRoute: () => office,
    path: '/einstellungen/notdienst',
    component: EmergencySurchargesScreen,
  }),
  createRoute({
    getParentRoute: () => office,
    path: '/einstellungen/lohnzuschlaege',
    component: WageSupplementsScreen,
  }),
  createRoute({
    getParentRoute: () => office,
    path: '/einstellungen/lohnabrechnung',
    component: PayrollSettingsScreen,
  }),
  createRoute({
    getParentRoute: () => office,
    path: '/einstellungen/tags',
    component: TagsScreen,
  }),
  createRoute({
    getParentRoute: () => office,
    path: '/einstellungen/fristen',
    component: DeadlineSettingsScreen,
  }),
  createRoute({
    getParentRoute: () => office,
    path: '/einstellungen/feiertage',
    component: HolidaysScreen,
  }),
  createRoute({
    getParentRoute: () => office,
    path: '/einstellungen/belehrungen',
    component: InstructionsScreen,
  }),
  createRoute({
    getParentRoute: () => office,
    path: '/einstellungen/regiebericht',
    component: ReportFieldsScreen,
  }),
  createRoute({
    getParentRoute: () => office,
    path: '/einstellungen/e-mail',
    component: MailSettingsScreen,
  }),
  createRoute({
    getParentRoute: () => office,
    path: '/einstellungen/sicherung',
    component: BackupScreen,
  }),
  createRoute({
    getParentRoute: () => office,
    path: '/einstellungen/datenschutz',
    component: PrivacyScreen,
  }),
  createRoute({
    getParentRoute: () => office,
    path: '/einstellungen/datenschutz/verzeichnis',
    component: ProcessingRecordScreen,
  }),
  createRoute({
    getParentRoute: () => office,
    path: '/einstellungen/zugaenge',
    component: StaffScreen,
  }),
  createRoute({
    getParentRoute: () => office,
    path: '/einstellungen/protokoll',
    component: AuditLogScreen,
  }),
]

export const officeRouter = createRouter({
  routeTree: root.addChildren([office.addChildren(routes), instance.addChildren(instanceRoutes)]),
  // Everything a screen reads comes out of the sync client, which holds it in
  // memory. There is nothing to wait for between routes, so there is nothing
  // to show while waiting.
  defaultPendingMs: 0,
  defaultRemountDeps: anewForEachRecord,
})
