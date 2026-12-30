import 'reflect-metadata'

import { serverPaths } from '@opengewerk/domain'
import {
  accountMails,
  authenticationHandler,
  ClosedIdentitySource,
  completeRoles,
  ConfigurationError,
  createServer,
  Database,
  FileStore,
  instanceIsEmpty,
  httpsPost,
  InstanceSettingsCache,
  invitationLinks,
  reachableOnly,
  readRendererConfiguration,
  fileScannerFrom,
  rendererFor,
  runInstance,
  SecretKey,
  smtpTransport,
  startupLine,
  startAddressSweep,
  startFileSweep,
  startSessionSweep,
  startUpdateRecords,
  startUpdateReports,
  stopOnSignals,
  takeOverFromEnvironment,
  tenantStorage,
  uploadAllowance,
  UploadLimits,
  vapidKeysFrom,
} from '@opengewerk/platform-server'

import { ApiModule } from './api/api.module.js'
import { access, createAuthentication, SessionIdentitySource } from './authentication/access.js'
import { application as opengewerk, readConfiguration } from './configuration.js'
import { DocumentFiles } from './api/document-files.js'
import { mailAttachments } from './mail/attachments.js'
import { accountMessages } from './mail/account-messages.js'
import { endInterruptedImports } from './datanorm/imports.js'
import { SellingPrices } from './pricing/selling-prices.js'
import { bookPendingPaymentsEverywhere } from './payments/pending.js'
import { startDeadlineWorker } from './deadlines/engine.js'
import { startMailWorker } from './mail/worker.js'
import { imapMailbox } from './mailbox/client.js'
import { InvoiceMailboxes, startInvoiceMailboxWorker } from './mailbox/mailbox.js'
import { procedureInstance } from './procedures/procedures.js'
import { startPushWorker } from './push/worker.js'

/**
 * Starts an instance.
 *
 * The identity source is better-auth's, unless `CLOSED` is set, in which case
 * it is the one that recognises nobody: the instance runs, migrates, reports
 * its health and hands out no data at all, the sign in and the first run setup
 * included. That is what an operator wants during a restore, and it is the
 * state this server shipped in until the authentication existed.
 *
 * better-auth's own routes are mounted as middleware, in front of Nest and
 * outside the guard. They have to be: a route that hands out a session cannot
 * ask for one, and the guard refuses everything that declares no right. What
 * protects them instead is their own layer, the rate limits and the origin
 * check from `createAuthentication`. Everything after signing in, the choice
 * of business included, is an ordinary route behind the guard.
 *
 * Migrations do not run from here. They run as a different role, before this
 * process starts, which is what keeps the application from ever connecting
 * with rights it must not have. `migrate.ts` is that step.
 */
async function start(): Promise<void> {
  const configuration = readConfiguration()
  const database = Database.connect(configuration.databaseUrl)

  if (!(await database.isReachable())) {
    await database.close()

    throw new ConfigurationError(
      'Keine Verbindung zur Datenbank. Läuft PostgreSQL, und stimmen Adresse und ' +
        'Zugangsdaten in DATABASE_URL?',
    )
  }

  // The name of the role is checked with the configuration; what the role can
  // do only the database knows (#685).
  const roleProblem = await database.roleProblem()

  if (roleProblem !== null) {
    await database.close()

    throw new ConfigurationError(roleProblem)
  }

  // The first trusted origin is the address the instance is reached at, the
  // one a link in a message has to point to.
  const origin = configuration.trustedOrigins[0] ?? ''

  // The settings of the instance (#188). MAIL_INTERNAL_HOSTS from the .env is
  // taken over once, so that an update switches off no mail server that
  // worked before it; after that its area decides. Kept in memory for the
  // check on every connection, and read again every half minute.
  if (await takeOverFromEnvironment(database, configuration.mailInternalHosts)) {
    console.log('MAIL_INTERNAL_HOSTS ist in die Einstellungen der Instanz übernommen.')
  }

  const instanceSettings = await InstanceSettingsCache.load(database)
  const stopInstanceSettings = instanceSettings.every(30_000)

  // Each business sets up its own mail server in the office, so there is
  // nothing to ask at startup: the key its password is sealed with is all the
  // instance brings. A closed instance sends nothing. It is closed for a
  // restore or a migration window, and a message out of a database that is
  // being put back is a message about a state that may not survive the hour.
  //
  // The connection reaches mail servers on the internet and the ones the
  // operators allow in the settings of the instance, nothing else in the
  // network the instance runs in; the check in the office and the job that
  // sends alike.
  const mail = configuration.closed
    ? null
    : {
        origin,
        key: SecretKey.from(configuration.sessionSecret),
        connect: reachableOnly(smtpTransport, {
          get internalHosts() {
            return instanceSettings.current().mailInternalHosts
          },
        }),
      }

  // Push to the devices of the people in a business (#284), where the .env
  // holds a key to sign with; without one the instance sends none and says so
  // under "Konto". The first trusted origin is who runs the instance, for the
  // operator of a push service. A closed instance sends nothing, as for mail.
  const push =
    !configuration.closed && configuration.vapidPrivateKey
      ? {
          vapid: vapidKeysFrom(configuration.vapidPrivateKey, origin),
          post: httpsPost(),
        }
      : null

  // After the mail, because the link to a new password and the notice of a
  // new passkey go out through the mail server of the instance, and through
  // the one of no business (opengewerk-haustechnik#81). A closed instance
  // sends none.
  const authentication = createAuthentication({
    database,
    secret: configuration.sessionSecret,
    trustedOrigins: configuration.trustedOrigins,
    ...(mail ? accountMails(database, mail, accountMessages) : {}),
  })

  const identities = configuration.closed
    ? new ClosedIdentitySource()
    : new SessionIdentitySource(authentication, database)

  // The file store and the renderer go in whether the instance is open or
  // closed. Closed, nothing reaches them, because every route that would is
  // behind the guard; open, they are what a PDF is printed with and kept in.
  // The trusted origins too: they open nothing, they only say which pages a
  // request that changes something may come from. And the record of the last
  // backup, which says when one ran and nothing else (#130).
  // One count of what goes into the store, for the routes and the mail
  // worker together: a print the worker makes for a message counts for its
  // tenant like the one somebody downloads.
  const files = new FileStore(configuration.storagePath)
  const output = {
    files,
    limits: new UploadLimits(
      files,
      uploadAllowance,
      Date.now,
      tenantStorage(database, instanceSettings),
    ),
    renderer: rendererFor(readRendererConfiguration()),
    // ClamAV at SCANNER_URL, which compose.yaml sets (#340); without it every
    // file is stored unchecked, and the screens say so.
    scanner: fileScannerFrom(),
    trustedOrigins: configuration.trustedOrigins,
    backupStatus: configuration.backupStatusPath,
    // The mailboxes for invoices (#339) reach what the mail servers reach.
    invoiceMailbox: configuration.closed
      ? null
      : imapMailbox({
          get internalHosts() {
            return instanceSettings.current().mailInternalHosts
          },
        }),
    version: configuration.version,
  }

  // The authentication goes in only when the instance is open, and that is
  // what puts the first run setup on the routing table at all. Closed, the
  // controller is not registered and its two routes are simply not there.
  // The setup code goes with it, because only the first run asks for it.
  //
  // What stands in front of the routes, in its order, and the interface from
  // the same process, are the foundation's (`createServer`). Absent during
  // development, where vite serves the two entry points itself and proxies
  // the API here; the line at the start says so out loud.
  const { application, interfaceDirectory } = await createServer(
    ApiModule.create(
      database,
      identities,
      configuration.closed
        ? output
        : {
            ...output,
            authentication,
            mail,
            push,
            setupCode: configuration.setupCode,
            instance: { settings: instanceSettings },
            updates: configuration.updates,
          },
    ),
    {
      authenticationHandler: configuration.closed ? null : authenticationHandler(authentication),
      serverPaths,
    },
  )

  // Stopped in this order when the container runtime asks (`stopOnSignals`).
  // The mail job first: a pass that is running finishes, so that a message
  // is not sent and then forgotten because the pool closed before the row
  // could say so. The deadlines likewise, a reminder that has its mark gets
  // its task; and push, whose pass writes down what became of each message.
  let mailWorker: { readonly stop: () => Promise<void> } | null = null
  let deadlineWorker: { readonly stop: () => Promise<void> } | null = null
  let mailboxWorker: { readonly stop: () => Promise<void> } | null = null
  let pushWorker: { readonly stop: () => Promise<void> } | null = null
  let fileSweep: { readonly stop: () => Promise<void> } | null = null
  let addressSweep: { readonly stop: () => Promise<void> } | null = null
  let sessionSweep: { readonly stop: () => Promise<void> } | null = null
  let updateRecords: { readonly stop: () => Promise<void> } | null = null
  let updateReports: { readonly stop: () => Promise<void> } | null = null

  stopOnSignals(opengewerk.name, [
    () => mailWorker?.stop(),
    () => deadlineWorker?.stop(),
    () => mailboxWorker?.stop(),
    () => pushWorker?.stop(),
    () => fileSweep?.stop(),
    () => addressSweep?.stop(),
    () => sessionSweep?.stop(),
    () => updateRecords?.stop(),
    () => updateReports?.stop(),
    stopInstanceSettings,
    () => application.close(),
    () => database.close(),
  ])

  // An import cut off by the last stop still says it runs, and would keep the
  // next out (#297). Ended before the first request, so that none started
  // after this start is ended with them. An instance whose database cannot
  // answer yet says so in the log and starts all the same.
  if (!configuration.closed) {
    await endInterruptedImports(database).catch((error: unknown) => {
      console.error('Unterbrochene Importe ließen sich nicht beenden.', error)
    })
  }

  // A business without a single role is one nobody can work in (ADR 0010).
  // The version from before the roles were rows goes on running between the
  // migration and this start, and a business it creates in that moment has
  // none. It gets the ones a business starts with here, before the first
  // request. Not on a closed instance, which writes nothing.
  if (!configuration.closed) {
    // The labels of the shipped roles, listed as a sentence names them.
    const labels = access.shippedRoles.map((role) => role.label)
    const shippedRoleNames =
      labels.length > 1
        ? `${labels.slice(0, -1).join(', ')} und ${labels.at(-1) ?? ''}`
        : labels.join('')
    await completeRoles(database, access)
      .then((completed) => {
        for (const tenantId of completed) {
          console.info(
            `Der Betrieb ${tenantId} hatte keine Rollen und hat ${shippedRoleNames} bekommen.`,
          )
        }
      })
      .catch((error: unknown) => {
        console.error('Die Rollen der Betriebe ließen sich nicht prüfen.', error)
      })
  }

  // The payments recorded before the open items (#327) book once, in the
  // order they came in, before the first request reads them.
  if (!configuration.closed) {
    await bookPendingPaymentsEverywhere(database)
      .then((booked) => {
        for (const [tenantId, count] of booked) {
          console.info(`Der Betrieb ${tenantId}: ${String(count)} Zahlungen nachgebucht.`)
        }
      })
      .catch((error: unknown) => {
        console.error('Die Zahlungen von vor den offenen Posten ließen sich nicht buchen.', error)
      })
  }

  // Selling prices a stop left half worked out anew after a markup changed
  // (#463) are taken up again, in the background.
  if (!configuration.closed) {
    void application
      .get(SellingPrices)
      .resume()
      .catch((error: unknown) => {
        console.error('Die Verkaufspreise ließen sich nicht weiter neu rechnen.', error)
      })
  }

  await application.listen(configuration.port, configuration.host)

  // The deadline engine runs on every instance that is open, with or without
  // a mail server: a reminder is a task first, and a message only where the
  // business can send one (#283).
  if (!configuration.closed) {
    deadlineWorker = startDeadlineWorker({
      database,
      instance: () =>
        procedureInstance(database, configuration.version, configuration.backupStatusPath),
    })
    mailboxWorker = startInvoiceMailboxWorker(application.get(InvoiceMailboxes))
    // The bytes of a file no business holds any more go out of the store,
    // once a day (#657). Not on a closed instance, which writes nothing.
    fileSweep = startFileSweep(database, output.files)
    // A new address whose link ran out goes, checked every hour (#862).
    addressSweep = startAddressSweep(database)
    // A session that ran out goes, with its stretch of work, checked every
    // hour (#1029).
    sessionSweep = startSessionSweep(database)
  }

  if (push) {
    pushWorker = startPushWorker({ database, vapid: push.vapid, post: push.post })
  }

  // The same store and renderer the routes use, so that the file a message
  // carries is the file the document keeps.
  const printing = new DocumentFiles(database, output.files, output.renderer, output.limits)

  // How an update from the area of the instance ended stands in the log of
  // the instance and of every business, and goes by mail to everybody who
  // runs it, once (#1093), where the Compose file shares the folders of the
  // service for updates. The logs need no mail server.
  if (configuration.updates && !configuration.closed) {
    updateRecords = startUpdateRecords(database, configuration.updates)
  }

  if (mail && configuration.updates && !configuration.closed) {
    updateReports = startUpdateReports({
      database,
      mail,
      messages: accountMessages,
      updates: configuration.updates,
    })
  }

  if (mail) {
    mailWorker = startMailWorker({
      database,
      connect: mail.connect,
      key: mail.key,
      origin,
      attachments: mailAttachments(printing, database),
      invitationLinks: invitationLinks(database, origin),
    })
  }

  // Asked once at startup, because the answer decides what somebody sees when
  // they open the address for the first time. A fresh installation that says
  // nothing here looks in the log exactly like one that is set up, and the
  // sentence saves whoever put it there from wondering where the login went.
  //
  // A sentence in the log is never worth a server that does not start, so a
  // database that cannot answer simply gets no sentence. That is the case on
  // an instance whose migrations have not run.
  //
  // Where the setup code is, and never the code itself (#215): the log of a
  // container is read by more people and kept longer than the .env.
  const empty = configuration.closed ? false : await instanceIsEmpty(database).catch(() => false)

  console.info(
    startupLine({
      name: opengewerk.name,
      host: configuration.host,
      port: configuration.port,
      interfaceServed: interfaceDirectory !== null,
      closed: configuration.closed,
      empty,
      setupCode: configuration.setupCode !== null,
      emptyInstance: access.sentences.emptyInstance,
    }),
  )
}

await runInstance(opengewerk.name, start)
