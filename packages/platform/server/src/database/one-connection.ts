import { AsyncLocalStorage } from 'node:async_hooks'

import type { Pool, PoolClient } from 'pg'

import { Database } from './database.js'

/** What a test reads where the code it runs asked for a second connection. */
export const secondConnection =
  'A second connection to the database was asked for inside a transaction. ' +
  'The pool of a process has ten: ten requests that do this at once wait for each other ' +
  'until the pool gives up, and every other request with them. ' +
  'Read it before the transaction or after it, or through the transaction itself.'

/** The transaction the running code is inside of, for as long as it holds its connection. */
const transactions = new AsyncLocalStorage<{ open: boolean }>()

type Work<Given, Result> = (given: Given) => Promise<Result>
type Taken = (error: Error | undefined, client?: PoolClient, release?: () => void) => void

/** The same work, known to run inside a transaction. */
type Inside = <Given, Result>(work: Work<Given, Result>) => Work<Given, Result>

/** Runs a transaction whose work knows that it is inside it, until its connection is given back. */
async function holding<Result>(run: (inside: Inside) => Promise<Result>): Promise<Result> {
  const transaction = { open: true }

  try {
    return await run((work) => (given) => transactions.run(transaction, () => work(given)))
  } finally {
    // What the work left running is outside from here on, and not before: the
    // connection is held through the commit as well.
    transaction.open = false
  }
}

function watched(database: Database): Database {
  // The pool is nobody's business but the database's own, except here.
  const { pool } = database as unknown as { readonly pool: Pool }
  const connect = pool.connect.bind(pool) as (taken?: Taken) => unknown

  pool.connect = ((taken?: Taken) => {
    if (transactions.getStore()?.open !== true) {
      return taken ? connect(taken) : connect()
    }

    const refusal = new Error(secondConnection)

    if (!taken) {
      return Promise.reject(refusal)
    }

    taken(refusal, undefined, () => undefined)
  }) as Pool['connect']

  const forTenant = database.forTenant.bind(database)
  const readingTenant = database.readingTenant.bind(database)
  const forInstance = database.forInstance.bind(database)
  const forInstanceAndTenant = database.forInstanceAndTenant.bind(database)

  database.forTenant = (actor, work) => holding((inside) => forTenant(actor, inside(work)))
  database.readingTenant = (actor, work) => holding((inside) => readingTenant(actor, inside(work)))
  database.forInstance = (work, ...rest) => holding((inside) => forInstance(inside(work), ...rest))
  database.forInstanceAndTenant = (reason, work, ...rest) =>
    holding((inside) => forInstanceAndTenant(reason, inside(work), ...rest))

  return database
}

let refusing = false

/**
 * From here on every `Database` refuses a second connection to code that is
 * inside one of its transactions. For the setup file of a package's tests: a
 * request that holds one connection and waits for another one stops the whole
 * instance as soon as ten of them do it at once, and one test at a time never
 * shows it.
 *
 * A test that holds something against the code it runs does so on a
 * connection of its own (`admin`), or outside, with `asSomebodyElse`.
 */
export function refuseSecondConnections(): void {
  if (refusing) {
    return
  }

  refusing = true

  const connect = Database.connect.bind(Database)

  Database.connect = (...given) => watched(connect(...given))
}

/** Runs what another request does while a test is inside a transaction of its own. */
export function asSomebodyElse<Result>(work: () => Result): Result {
  return transactions.exit(work)
}
