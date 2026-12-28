import { QueryClient, QueryClientProvider, queryOptions, useQuery } from '@tanstack/react-query'
import { syncRights } from '@opengewerk/platform-domain'
import { type ReactNode, useEffect } from 'react'

import {
  accountChanged,
  isRefusedForGood,
  onOtherAccount,
  RequestRefused,
} from '../sync/transport.js'
import { type Account, availableTenants, currentAccount, legalTexts } from './session.js'

/**
 * The cache for what is not a synced record.
 *
 * Two kinds of state live in an application and they are kept apart. What a
 * device has to be able to read in a cellar goes through the sync client,
 * which holds it in IndexedDB and answers without a network. What only makes
 * sense with a connection, who is signed in, which tenants, which devices,
 * goes through here.
 *
 * Mixing them is the mistake this split exists to avoid: a list behind a
 * query cache would be empty offline and would look like a tenant that has
 * nothing.
 */
export const queries = new QueryClient({
  defaultOptions: {
    queries: {
      // Once, and only where asking again can change the answer. A desk is
      // not on a train, and a question that fails twice usually fails for a
      // reason that a third attempt will not change. A refusal is an answer:
      // a record that is gone stays gone. Asked again all the same, the
      // second attempt waits for a window somebody looks at, and a screen in
      // a tab behind another took that wait for a missing connection.
      retry: (attempt, error) => attempt < 1 && !isRefusedForGood(error),
      // An expired session has to be noticed, and these answers are small.
      refetchOnWindowFocus: true,
      staleTime: 30_000,
    },
  },
})

/**
 * The legal texts of the instance (opengewerk-haustechnik#129), for the foot
 * of the sign in and the page they stand on. Asked once per page and kept:
 * they change a handful of times in the life of an instance, and a foot that
 * asked again on every step of the sign in would cost a request each time.
 * Without an answer the foot shows no link, which is what it shows for a text
 * that is not kept.
 */
export const legalTextsQuery = queryOptions({
  queryKey: ['legal-texts'],
  queryFn: legalTexts,
  staleTime: Number.POSITIVE_INFINITY,
  retry: false,
})

/**
 * Who is signed in, the one question every screen may ask and every screen
 * asks in the same way.
 *
 * One definition, because the options travel with the query and not with the
 * screen: a second screen asking with other options changes them for all.
 * That is how a device could not start offline even after it could: the gate
 * asked without retrying, a list further down asked with a retry, and the
 * retry, waiting for a focus that a phone in a pocket does not have, put the
 * question back to "not answered yet" and the gate back in front (#123).
 *
 * Asked even when the browser says it is offline. Paused, as TanStack Query
 * does by default, the question never settles; asked, `currentAccount`
 * answers with who was signed in here last.
 */
export const accountQuery = queryOptions({
  queryKey: ['account'],
  queryFn: currentAccount,
  // An expired session has to be noticed, and the answer is cheap. Asking
  // again on every focus is what turns "nothing works any more" into a sign
  // in screen.
  staleTime: 30_000,
  retry: false,
  networkMode: 'always',
})

/** The answers that belong to the browser, whoever is signed in: who that is, and the legal texts. */
const keptAcrossAccounts = new Set(['account', 'legal-texts'])

/**
 * Takes every answer out of the cache once another account or another tenant
 * is signed in on this page, before a screen of the new one reads it.
 *
 * The keys of the screens name what they ask for and not for whom: the
 * requests for access of one tenant were otherwise shown to the next account
 * signed in on the same page, until the answer for it arrived, and for good
 * where asking again failed. The answer of `accountQuery` says who it is now;
 * when that changes, what was asked for the one before goes, and so does what
 * is still on its way for it (`accountChanged`): an answer that came later
 * would otherwise land in the emptied cache. Returns the way to stop watching.
 */
export function forgetOnAccountChange(client: QueryClient): () => void {
  const whoOf = (account: Account | null | undefined) =>
    account ? `${account.userId}:${account.tenantId ?? ''}` : null
  // Whoever the cache already names when watching begins, so that the first
  // answer after it that names somebody else counts as a change as well.
  const present = client.getQueryState<Account | null>(accountQuery.queryKey)
  let known: string | null | undefined =
    present?.status === 'success' ? whoOf(present.data) : undefined

  return client.getQueryCache().subscribe((event) => {
    if (event.query.queryKey[0] !== 'account' || event.query.state.status !== 'success') {
      return
    }

    const who = whoOf(event.query.state.data as Account | null | undefined)

    if (known !== undefined && who !== known) {
      accountChanged()
      client.removeQueries({
        predicate: (query) => !keptAcrossAccounts.has(String(query.queryKey[0])),
      })
    }

    known = who
  })
}

/**
 * Takes an answer out of the cache once the server refuses it. A screen goes on
 * showing what it read before where reading it anew only failed, and would show
 * what was refused again as soon as the next try ends in a lost connection
 * (opengewerk#1365). Not where nobody is signed in any more, which is the gate's
 * to see to, and not what belongs to the browser. Returns the way to stop
 * watching.
 */
export function forgetRefused(client: QueryClient): () => void {
  return client.getQueryCache().subscribe((event) => {
    if (event.type !== 'updated' || event.action.type !== 'error') {
      return
    }

    const { query } = event
    const error: unknown = event.action.error

    if (
      query.state.data !== undefined &&
      isRefusedForGood(error) &&
      !(error instanceof RequestRefused && error.status === 401) &&
      !keptAcrossAccounts.has(String(query.queryKey[0]))
    ) {
      query.setState({ data: undefined })
    }
  })
}

/**
 * Asks again who is signed in whenever the server says another account is
 * signed in on the browser than the one this page named (opengewerk#882),
 * from a screen as much as from the sync client. The answer moves the page
 * to the one signed in now, as a look at the tab would have: the gate takes
 * the screens of the one before away and names the new one (`Boot`).
 * Returns the way to stop hearing.
 *
 * A question already under way is not asked over again: the refusal may come
 * from within it, from a sign out it ends, and asking over again on every
 * refusal would ask and be refused without end.
 */
export function askAgainOnOtherAccount(client: QueryClient): () => void {
  return onOtherAccount(() => {
    void client.invalidateQueries({ queryKey: accountQuery.queryKey }, { cancelRefetch: false })
  })
}

/**
 * The cache for the screens of an application, with what goes with it on
 * every page: the answers of the account before go when another signs in
 * (`forgetOnAccountChange`), one the server refuses goes as well
 * (`forgetRefused`), and who is signed in is asked again when the server names
 * another account (`askAgainOnOtherAccount`).
 */
export function QueryProvider({
  client,
  children,
}: {
  readonly client: QueryClient
  readonly children: ReactNode
}) {
  useEffect(() => forgetOnAccountChange(client), [client])
  useEffect(() => forgetRefused(client), [client])
  useEffect(() => askAgainOnOtherAccount(client), [client])

  return <QueryClientProvider client={client}>{children}</QueryClientProvider>
}

/**
 * The tenants of whoever is signed in, with the rights of each: the one
 * question every check of a right and every header asks, in one definition
 * for the reason given at `accountQuery`.
 */
export const tenantsQuery = queryOptions({
  queryKey: ['tenants'],
  queryFn: availableTenants,
  // The rights of a session seldom change while somebody looks at a
  // screen, and when they do the routes behind this say so at once.
  staleTime: 5 * 60_000,
  retry: false,
})

/**
 * What the person in front of this screen may do in the tenant they are
 * working in.
 *
 * Both answers are already asked for elsewhere and both are cached, so this
 * costs nothing on a screen that has been open for a moment. It is read from
 * the same two places the gate reads: which tenant the session is on, and
 * what the membership in it adds up to.
 *
 * The rights are the ones the server resolved from the roles of the tenant
 * (ADR 0010), the same ones its guard asks. This code holds no opinion of its
 * own about what a role allows: a tenant can change what a role may do, and
 * a screen that asked a list in here would go on offering what the server
 * refuses.
 *
 * A right is a string here. Which ones there are is the catalogue of the
 * application, which gives this question the names it may be asked with.
 *
 * It decides what the navigation offers and nothing else. A hidden entry is a
 * courtesy; the gate is the guard on the server, which asks the same question
 * on every request. Somebody who types the address of a screen they may not
 * use reaches it and then gets a refusal from the routes behind it, which is
 * the right way round.
 */
export function useRight(right: string): boolean {
  return useRights().includes(right)
}

const none: readonly string[] = []

/** The tenant they are working in. Nothing until both answers are there. */
function useTenantHere() {
  const account = useQuery(accountQuery)
  const tenants = useQuery(tenantsQuery)

  return tenants.data?.find((tenant) => tenant.id === account.data?.tenantId)
}

/**
 * Whether the person exchanges data with the server here. Known not to only
 * once their rights are: a page opened without a network shows its strip.
 */
export function useExchanges(): boolean {
  const here = useTenantHere()

  return here === undefined || here.rights.includes(syncRights.read)
}

/**
 * Every right of the person in the tenant they are working in, for a list
 * that is narrowed by them, as the settings an application lists with the
 * right each of them takes. Nothing until both answers are there.
 */
export function useRights(): readonly string[] {
  return useTenantHere()?.rights ?? none
}
