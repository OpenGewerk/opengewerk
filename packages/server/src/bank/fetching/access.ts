import type { TenantId } from '@opengewerk/domain'
import type { SecretKey, TenantTransaction } from '@opengewerk/platform-server'
import { and, eq, isNull, lt, lte, or, sql } from 'drizzle-orm'

import { bankAccesses } from '../../database/schema/index.js'
import { keepSecret, readSecret } from '../../secrets/store.js'
import type { Days } from './period.js'

/**
 * The access of a business to its bank (#1461), one for each business: whom
 * to ask, with which login, and how the last fetch ended. The PIN is not
 * here, it lies sealed with the other credentials.
 */
export type BankAccessRow = typeof bankAccesses.$inferSelect

/**
 * A fetch that has the place of its business. The place ends by itself at
 * `until`, so that one whose server went away does not hold it for good; the
 * same moment says whose place it is.
 */
export interface Run {
  readonly accessId: BankAccessRow['id']
  readonly tenantId: TenantId
  readonly until: Date
  /** How many tries in a row were unclear when it took the place. */
  readonly tries: number
}

/**
 * What a fetch does to the count of unclear tries. `cleared` where the bank
 * answered the question for the transactions: only then has every bank
 * looked at the PIN, whenever it does so. `one_more` where something with the
 * PIN went out and what became of it is not known. `kept` where nothing went
 * out, or where all was answered and nothing said about the PIN.
 */
export type Tries = 'kept' | 'one_more' | 'cleared'

/** An unclear try may be a refused one, and a bank locks the account after a few: not a third. */
const mostUnclearTries = 2

/** Why a fetch brought nothing. No sentence of the bank is kept, only one of these. */
export type FetchFailure = NonNullable<BankAccessRow['lastFailure']>

export const isRunning = (access: BankAccessRow, now: Date): boolean =>
  access.runningUntil !== null && access.runningUntil > now

/**
 * Whether the bank must not be asked with the PIN that is kept: it refused
 * it, a fetch is over without anybody having written down what became of its
 * login, or two in a row did not hear what the bank made of it.
 */
export const isLocked = (access: BankAccessRow, now: Date): boolean =>
  access.lockedAt !== null ||
  (!isRunning(access, now) && (access.loginOpen || access.unclearTries >= mostUnclearTries))

/** Whether one more unclear try locks the access, for whoever is about to click. */
export const isLastTry = (access: BankAccessRow, now: Date): boolean =>
  !isRunning(access, now) && !isLocked(access, now) && access.unclearTries > 0

/** Whether the last fetch is over without anybody having written how: its server went away, or the database. */
export const isUnfinished = (access: BankAccessRow, now: Date): boolean =>
  access.runningUntil !== null && access.runningUntil <= now

export async function readAccess(tx: TenantTransaction): Promise<BankAccessRow | null> {
  const [row] = await tx.select().from(bankAccesses).where(isNull(bankAccesses.deletedAt))

  return row ?? null
}

/**
 * Seals the PIN of the access and lifts its lock, both or neither. The only
 * way a lock ends: the bank refused this PIN or may have, and asking it again
 * with the same one may cost the account. What was wrong with the one before
 * is forgotten with it.
 */
export async function keepBankPin(
  tx: TenantTransaction,
  key: SecretKey,
  tenantId: TenantId,
  pin: string,
): Promise<void> {
  // The row first, as in `lockAccess`: what is late there waits here, and reads the new PIN then.
  await tx
    .update(bankAccesses)
    .set({ lockedAt: null, loginOpen: false, unclearTries: 0, lastFailure: null })
    .where(eq(bankAccesses.tenantId, tenantId))
  await keepSecret(tx, key, tenantId, 'bank_pin', pin)
}

/**
 * Takes the place for a fetch until `until`, or null where the access is
 * locked or a fetch has it. One statement with its conditions: of several at
 * once the database lets one through. How many tries were unclear by then
 * comes with it, because what was read before may be from before the end of
 * another fetch.
 */
export async function claimRun(tx: TenantTransaction, now: Date, until: Date): Promise<Run | null> {
  const [row] = await tx
    .update(bankAccesses)
    .set({ runningUntil: until })
    .where(
      and(
        eq(bankAccesses.loginOpen, false),
        isNull(bankAccesses.deletedAt),
        isNull(bankAccesses.lockedAt),
        lt(bankAccesses.unclearTries, mostUnclearTries),
        or(isNull(bankAccesses.runningUntil), lte(bankAccesses.runningUntil, now)),
      ),
    )
    .returning({
      accessId: bankAccesses.id,
      tenantId: bankAccesses.tenantId,
      tries: bankAccesses.unclearTries,
    })

  return row === undefined ? null : { ...row, until }
}

/** The row of a fetch, as long as the place is still its own. */
const ownPlace = (run: Run) =>
  and(eq(bankAccesses.id, run.accessId), eq(bankAccesses.runningUntil, run.until))

/**
 * One more try, but for a login that is counted already or belongs to a PIN
 * that was replaced since: both have closed it.
 */
const oneMoreTry = sql`least(${mostUnclearTries}::integer, ${bankAccesses.unclearTries} + case when ${bankAccesses.loginOpen} then 1 else 0 end)`

/**
 * Writes down that the PIN is about to be sent, before the first message with
 * it: whatever happens to this server from here on, nobody signs in with the
 * same PIN until somebody has written down how it ended. False where nothing
 * may be sent, because the place is lost, another PIN is kept by now, or a
 * refusal of this one was written late, behind the claim of the place.
 */
export async function openLogin(
  tx: TenantTransaction,
  key: SecretKey,
  run: Run,
  pin: string,
): Promise<boolean> {
  // The row first, as in `keepBankPin`: another PIN is there before or comes behind.
  const [own] = await tx
    .select({ lockedAt: bankAccesses.lockedAt })
    .from(bankAccesses)
    .where(ownPlace(run))
    .for('update')
  const kept = await readSecret(tx, key, run.tenantId, 'bank_pin')

  if (own?.lockedAt !== null || kept.state !== 'readable' || kept.value !== pin) {
    return false
  }

  await tx.update(bankAccesses).set({ loginOpen: true }).where(ownPlace(run))

  return true
}

/**
 * Writes down that the bank took the last login of a fetch. What it says to
 * the question may still be about the PIN, so that counts as a try from here
 * on, until it is answered: where the server goes away then, nobody has to
 * wait for another PIN, but it does not happen without end either.
 */
export async function closeLogin(tx: TenantTransaction, run: Run): Promise<void> {
  await tx
    .update(bankAccesses)
    .set({ loginOpen: false, unclearTries: oneMoreTry })
    .where(ownPlace(run))
}

/**
 * Keeps the place for longer once the bank has answered the question, the PIN
 * being none any more, or null where the place is lost: then nothing may be
 * written any more.
 */
export async function keepRun(tx: TenantTransaction, run: Run, until: Date): Promise<Run | null> {
  const kept = await tx
    .update(bankAccesses)
    .set({ runningUntil: until, loginOpen: false, unclearTries: 0 })
    .where(ownPlace(run))
    .returning({ id: bankAccesses.id })

  return kept.length === 0 ? null : { ...run, until }
}

/**
 * Takes the row of the access for the rest of a transaction that writes what
 * a fetch brought, or says that the place is lost. The row first and the
 * counter of the business after it, which every row written takes: whoever
 * reads missing days in or keeps another PIN takes them in this order, and
 * the other way round each would wait for the other.
 */
export async function holdPlace(tx: TenantTransaction, run: Run): Promise<boolean> {
  const held = await tx
    .select({ id: bankAccesses.id })
    .from(bankAccesses)
    .where(ownPlace(run))
    .for('update')

  return held.length > 0
}

/**
 * Writes down that the bank refused the login, also late and also where the
 * place is lost: what counts is that this PIN was refused. Not where another
 * PIN was kept meanwhile, which nobody has tried yet.
 */
export async function lockAccess(
  tx: TenantTransaction,
  key: SecretKey,
  run: Run,
  refusedPin: string,
  now: Date,
): Promise<boolean> {
  await tx
    .select({ id: bankAccesses.id })
    .from(bankAccesses)
    .where(eq(bankAccesses.id, run.accessId))
    .for('update')

  const kept = await readSecret(tx, key, run.tenantId, 'bank_pin')

  if (kept.state === 'readable' && kept.value !== refusedPin) {
    return false
  }

  await tx
    .update(bankAccesses)
    .set({ lockedAt: sql`coalesce(${bankAccesses.lockedAt}, ${now.toISOString()}::timestamptz)` })
    .where(eq(bankAccesses.id, run.accessId))

  return true
}

export type RunResult =
  | { readonly failure: FetchFailure }
  | {
      readonly failure: null
      readonly added: number
      /** Null where the bank said nothing to tell it by: what was known before stays. */
      readonly balanceDiffers: boolean | null
      /** The days nobody asked for and the bank does not give any more. */
      readonly missing: Days | null
      readonly systemId: string | null
    }

/**
 * Days that are missing, with those that were missing already. They stay
 * until somebody says that they are read in: no later fetch brings them. From
 * the first to the last, so that there may be days between that are there.
 */
const missingWith = ({ from, until }: Days) => ({
  missingFrom: sql`least(${bankAccesses.missingFrom}, ${from}::date)`,
  missingUntil: sql`greatest(${bankAccesses.missingUntil}, ${until}::date)`,
})

/**
 * Forgets the days that are missing, because somebody has read them in. Only
 * those that person was shown: what came since is still to be read in.
 */
export async function forgetMissing(tx: TenantTransaction, { from, until }: Days): Promise<void> {
  await tx
    .update(bankAccesses)
    .set({ missingFrom: null, missingUntil: null })
    .where(and(eq(bankAccesses.missingFrom, from), eq(bankAccesses.missingUntil, until)))
}

const triesAfter = (run: Run, tries: Tries) =>
  ({
    cleared: 0,
    one_more: oneMoreTry,
    // As it was when it began: `closeLogin` may have counted, and another PIN set it to none.
    kept: sql`least(${bankAccesses.unclearTries}, ${run.tries}::integer)`,
  })[tries]

/**
 * Writes how a fetch ended and gives its place back, or nothing where the
 * place is lost. A refused login is written in the same transaction, before.
 */
export async function finishRun(
  tx: TenantTransaction,
  run: Run,
  result: RunResult,
  tries: Tries,
  now: Date,
): Promise<boolean> {
  const finished = await tx
    .update(bankAccesses)
    .set({
      runningUntil: null,
      loginOpen: false,
      unclearTries: triesAfter(run, tries),
      lastEndedAt: now,
      lastFailure: result.failure,
      ...(result.failure === null
        ? {
            lastSucceededAt: now,
            lastAdded: result.added,
            ...(result.missing === null ? {} : missingWith(result.missing)),
            ...(result.balanceDiffers === null
              ? {}
              : { lastBalanceDiffers: result.balanceDiffers }),
            ...(result.systemId === null ? {} : { systemId: result.systemId }),
          }
        : {}),
    })
    .where(ownPlace(run))
    .returning({ id: bankAccesses.id })

  return finished.length > 0
}
