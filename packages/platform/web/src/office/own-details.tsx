import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import type { FormEvent } from 'react'

import { Button } from '../components/button.js'
import { Field } from '../components/field.js'
import { Panel } from '../components/panel.js'
import { moment } from '../format.js'
import { accountQuery } from '../session/queries.js'
import {
  changeOwnAccount,
  discardWaitingAddress,
  sendAddressLink,
  waitingAddress,
} from '../session/session.js'
import { readWhereLost } from '../session/read-anew.js'
import { isRefusedForGood, RequestRefused } from '../sync/transport.js'
import { useDoubts } from './doubts.js'
import { Reconfirmation } from './passkeys.js'
import { Saved } from './settings.js'

/**
 * "Eigene Angaben", as the board "Konto (3)" draws it: the name and the
 * address of one's own account, changed after confirming again with the
 * password and the code from the app (opengewerk-haustechnik#128).
 *
 * The one way to change an account that works for more than one tenant or
 * runs the instance, which nobody else corrects. The confirmation is asked
 * only once there is something to change, and what was changed goes into the
 * log of every tenant the account works in; that is the server's.
 *
 * A new address waits for the link in the mail to it (opengewerk#754), as
 * the board "Konto: neue E-Mail-Adresse wartet auf Bestätigung" draws it;
 * the card says so, sends the link again or takes the address back. An
 * address that was never confirmed gets a link of its own from here.
 */
export function OwnDetails() {
  const queries = useQueryClient()
  const account = useQuery(accountQuery)
  const waiting = useQuery({ queryKey: ['waiting-address'], queryFn: waitingAddress })
  const [sent, setSent] = useState(false)
  const [name, setName] = useState<string | null>(null)
  const [email, setEmail] = useState<string | null>(null)
  const [confirming, setConfirming] = useState(false)
  // While a waiting address is taken back nothing else goes out: the answer ends the doubt
  // about the address, and must not meet that of a later change.
  const [discarding, setDiscarding] = useState(false)
  const [trouble, setTrouble] = useState<string | null>(null)
  const [saved, setSaved] = useState(false)
  // What was asked for without an answer (opengewerk#1522): it may have come through,
  // and goes out again, also where it was set back to what the account said before.
  // The account read again does not tell: without a connection it is the one kept here.
  const unsure = useDoubts({
    name: account.data?.name ?? '',
    email: account.data?.email.toLowerCase() ?? '',
  })
  // The addresses asked for here, without an answer or waiting for their link. One that
  // waits and is none of them was entered elsewhere, in another tab, and stays.
  const [addresses, setAddresses] = useState<readonly string[]>([])

  // What stands in the fields: what was typed, or else what the account says.
  const shownName = name ?? account.data?.name ?? ''
  const shownEmail = email ?? account.data?.email ?? ''
  const anotherEmail = shownEmail.trim().toLowerCase() !== account.data?.email.toLowerCase()
  const change = {
    ...(account.data && (shownName.trim() !== account.data.name || unsure.has('name'))
      ? { name: shownName }
      : {}),
    ...(account.data && (anotherEmail || unsure.has('email')) ? { email: shownEmail } : {}),
  }
  const changed = Object.keys(change).length > 0
  const problem =
    shownName.trim() === ''
      ? 'Der Name fehlt.'
      : !shownEmail.includes('@')
        ? 'Die E-Mail-Adresse sieht nicht wie eine aus.'
        : null

  function ask(event: FormEvent) {
    event.preventDefault()
    setTrouble(problem)
    setSaved(false)

    if (problem === null && changed) {
      setConfirming(true)
    }
  }

  async function send() {
    // Whether the address that waited may be gone, whatever comes of the rest.
    let discarded = false
    const addressAsked = () => {
      if (change.email !== undefined) {
        setAddresses((before) => [...before, shownEmail.trim().toLowerCase()])
      }
    }

    try {
      // Set back to the one in force: the one that may wait for its link must not
      // take effect any more, and a change that changes nothing leaves it.
      if (unsure.has('email') && !anotherEmail) {
        await discardWaitingAddress(addresses)
        discarded = true
      }

      const answer = await changeOwnAccount(change)
      // A server from before opengewerk#754 answers without it, and changed it all.
      const waits = (answer.pending ?? null) !== null

      if (waits) {
        // Should the next one get lost, this one may still be the one that waits.
        addressAsked()
      }

      setName(null)
      setEmail(null)
      unsure.settle(['name', 'email'])
      setSaved(!waits)
      setSent(waits)
      void queries.invalidateQueries({ queryKey: accountQuery.queryKey })
      void queries.invalidateQueries({ queryKey: ['waiting-address'] })
    } catch (error) {
      setTrouble(error instanceof RequestRefused ? error.message : 'Die Änderung kam nicht an.')

      if (!isRefusedForGood(error)) {
        addressAsked()
        unsure.add({
          ...(change.name === undefined ? {} : { name: change.name.trim() }),
          ...(change.email === undefined ? {} : { email: change.email.trim().toLowerCase() }),
        })
      }

      if (discarded) {
        void queries.invalidateQueries({ queryKey: ['waiting-address'] })
      }

      void readWhereLost(queries, error, accountQuery.queryKey)
      void readWhereLost(queries, error, ['waiting-address'])
    } finally {
      setConfirming(false)
    }
  }

  async function again() {
    setTrouble(null)

    try {
      await sendAddressLink()
      setSent(true)
      void queries.invalidateQueries({ queryKey: ['waiting-address'] })
    } catch (error) {
      setTrouble(error instanceof RequestRefused ? error.message : 'Die Mail kam nicht an.')
      void readWhereLost(queries, error, ['waiting-address'])
    }
  }

  async function discard(shown: string) {
    setTrouble(null)
    setDiscarding(true)
    // Left in the field, it would be asked for once more with the next change.
    setEmail((typed) => (typed?.trim().toLowerCase() === shown.toLowerCase() ? null : typed))

    try {
      await discardWaitingAddress([shown])
      setSent(false)
      // This one is given up. Another one asked for here may have taken its place since.
      unsure.settle(['email'], shown.toLowerCase())
      void queries.invalidateQueries({ queryKey: ['waiting-address'] })
    } catch (error) {
      setTrouble(error instanceof RequestRefused ? error.message : 'Das kam nicht an.')
      void readWhereLost(queries, error, ['waiting-address'])
    } finally {
      setDiscarding(false)
    }
  }

  const pending = waiting.data ?? null
  const unconfirmed = pending === null && account.data?.emailVerified === false

  return (
    <Panel title="Eigene Angaben" roomy>
      <form noValidate className="flex flex-col gap-2.5" onSubmit={ask}>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field
            label="Name"
            autoComplete="name"
            value={shownName}
            disabled={confirming}
            onChange={(event) => {
              setName(event.target.value)
              setSaved(false)
            }}
          />
          <Field
            label="E-Mail"
            type="email"
            autoComplete="email"
            value={shownEmail}
            disabled={confirming}
            onChange={(event) => {
              setEmail(event.target.value)
              setSaved(false)
            }}
          />
        </div>
        {confirming ? null : (
          <div className="flex flex-wrap items-center gap-3">
            <Button type="submit" disabled={!changed || discarding}>
              Ändern
            </Button>
            <span className="text-[12px] text-ink-muted">
              Mit erneuter Bestätigung durch Passwort und Code. Eine neue E-Mail-Adresse gilt erst,
              wenn der Link in der Mail an sie geöffnet ist.
            </span>
          </div>
        )}
      </form>
      {pending ? (
        <div
          role="status"
          className="mt-2.5 flex flex-col gap-2 rounded-[5px] border border-line bg-surface-sunken p-3"
        >
          <p className="text-[13px] leading-[1.5]">
            Neue Adresse <strong>{pending.email}</strong> wartet auf Bestätigung. Der Link in der
            Mail an sie gilt bis {moment(pending.expiresAt)}; bis dahin gilt die bisherige.
            {sent ? ' Die Mail ist unterwegs.' : ''}
          </p>
          <div className="flex flex-wrap gap-1.5">
            <Button
              size="small"
              disabled={discarding}
              onClick={() => {
                void again()
              }}
            >
              Mail erneut senden
            </Button>
            <Button
              size="small"
              disabled={discarding || confirming}
              onClick={() => {
                void discard(pending.email)
              }}
            >
              Verwerfen
            </Button>
          </div>
        </div>
      ) : null}
      {unconfirmed ? (
        <div
          role="status"
          className="mt-2.5 flex flex-col gap-2 rounded-[5px] border border-line bg-surface-sunken p-3"
        >
          <p className="text-[13px] leading-[1.5]">
            Diese Adresse ist noch nicht bestätigt. Mit dem Link in einer Mail an sie gilt sie als
            deine, und erst dann findet eine Benennung oder eine Einladung per Link das Konto über
            sie.{sent ? ' Die Mail ist unterwegs.' : ''}
          </p>
          <div>
            <Button
              size="small"
              onClick={() => {
                void again()
              }}
            >
              Adresse bestätigen
            </Button>
          </div>
        </div>
      ) : null}
      {confirming ? (
        <section
          aria-label="Eigene Angaben bestätigen"
          className="mt-2.5 rounded-[5px] border border-line bg-surface-sunken p-3"
        >
          <Reconfirmation
            narrow
            onConfirmed={send}
            onCancel={() => {
              setConfirming(false)
            }}
          />
        </section>
      ) : null}
      {trouble ? (
        <p role="alert" className="mt-2.5 text-[13px] font-semibold text-conflict">
          {trouble}
        </p>
      ) : null}
      {saved ? (
        <div className="mt-2.5">
          <Saved />
        </div>
      ) : null}
    </Panel>
  )
}
