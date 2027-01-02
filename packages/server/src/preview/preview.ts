import 'reflect-metadata'

import type { IsoDate } from '@opengewerk/domain'
import { Database, interfacePath, newId } from '@opengewerk/platform-server'

import { runDeadlineCycle, startDeadlineWorker } from '../deadlines/engine.js'
import { applicationDatabaseUrl } from '../database/test-database.js'
import { procedureInstance } from '../procedures/procedures.js'
import {
  admitPreviewUser,
  dateDunningSamples,
  dateSampleYears,
  plantInquiry,
  preparePreviewDatabase,
  previewDatabaseUrl,
  previewIdentity,
  previewPort,
  PreviewRefused,
  previewVersion,
  refuseProduction,
} from './preview-database.js'
import { plantBankAccess, previewBank, previewBankUrl } from './preview-bank.js'
import { openPreview } from './preview-server.js'
import { dunningSampleSubject, plantSampleData } from './sample-data.js'

/**
 * Starts the preview: `pnpm run preview` in the root of the repository, which
 * builds the interface first.
 *
 * A fresh database with a sample business on every start, the server on
 * 127.0.0.1, and every request counted as the owner of that business. What
 * keeps this away from an installation is written at each fence: this folder
 * is not compiled into `dist`, the start is refused under
 * `NODE_ENV=production` and against a database that is not local or not
 * named for the purpose, and the address to listen on is not configurable.
 */

/** Today where the sample business is, not in UTC. */
function today(): IsoDate {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Berlin' }).format(new Date())
}

async function start(): Promise<void> {
  refuseProduction()

  const url = previewDatabaseUrl()
  const port = previewPort()
  const bankUrl = previewBankUrl()
  // A new business on every start, and with it a new local copy in the
  // browser. The copy of the last start would otherwise sit ahead of a
  // database that was just emptied.
  const tenant = { id: newId<'tenant'>(), name: 'Elektro Nord GmbH (Vorschau)' }

  const admin = await preparePreviewDatabase(url)

  try {
    await admitPreviewUser(admin, tenant)
  } catch (error) {
    await admin.end()

    throw error
  }

  const identity = previewIdentity(tenant.id)
  const database = Database.connect(applicationDatabaseUrl(url))
  const application = await openPreview(
    database,
    identity,
    bankUrl === null ? undefined : previewBank(bankUrl),
  )

  // 127.0.0.1 and nothing else, whatever HOST says. A server that lets every
  // request through has no business on an interface somebody else can reach.
  await application.listen(port, '127.0.0.1')

  const address = `http://127.0.0.1:${String(port)}`

  try {
    await plantSampleData(address, today())
    await dateSampleYears(admin, tenant.id)
    await plantInquiry(admin, tenant.id)
    await dateDunningSamples(admin, tenant.id, dunningSampleSubject)

    if (bankUrl !== null) {
      await plantBankAccess(database, tenant.id, address, bankUrl, today())
    }
  } catch (error) {
    // It listens by now, and would keep the process and the port after the
    // message. What fails here must not hide why the start did.
    await application.close().catch(() => undefined)
    await database.close().catch(() => undefined)

    throw error
  } finally {
    await admin.end()
  }

  // The deadlines follow what was just planted, once at once and then every
  // minute like on an installation, so that the list "Fristen" has its open
  // quote and a change made in the preview shows there too (#283).
  // The documentation of the procedures is compared with it (#346), with the
  // version its route names and no backup, or the two would take turns.
  const job = { database, instance: () => procedureInstance(database, previewVersion(), null) }

  await runDeadlineCycle(job)
  const deadlines = startDeadlineWorker(job)

  for (const signal of ['SIGTERM', 'SIGINT'] as const) {
    process.once(signal, () => {
      void deadlines
        .stop()
        .then(() => application.close())
        .then(() => database.close())
    })
  }

  console.info(
    `Die Vorschau läuft unter ${address}. Jede Anfrage läuft ohne Anmeldung mit der Rolle ` +
      `Inhaber in "${tenant.name}". Die Beispieldaten entstehen bei jedem Start neu; ` +
      'was hier geändert wird, ist beim nächsten Start wieder weg.' +
      (interfacePath()
        ? ''
        : ' Es ist keine gebaute Oberfläche dabei; "pnpm run preview" im Wurzelverzeichnis ' +
          'baut sie mit.'),
  )
}

try {
  await start()
} catch (error) {
  // A refusal gets its sentence and nothing else, like a configuration
  // mistake on an instance: a stack trace above it buries what to do.
  if (error instanceof PreviewRefused) {
    console.error(error.message)
  } else {
    console.error('Die Vorschau konnte nicht starten.', error)
  }

  process.exitCode = 1
}
