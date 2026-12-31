/**
 * The connection of a tax firm (#351, Feature-Gliederung 4.13): what a
 * business lets the hub of its firm see, by the contract of the repository
 * `opengewerk-api-spec`.
 */

/** The version of the contract this application answers to. */
export const taxFirmContract = '0.8.0'

/**
 * Whether a hub built against `asked` can read what is answered here. The
 * major decides, except while it is 0: the contract may change in any minor
 * until then.
 */
export function servesContract(asked: string, served = taxFirmContract): boolean {
  const [, major, minor] = /^(\d+)\.(\d+)\.\d+$/.exec(asked) ?? []
  const [ownMajor, ownMinor] = served.split('.')

  return major === ownMajor && (ownMajor !== '0' || minor === ownMinor)
}

/**
 * What a firm may be let see. The contract knows more, for writing; each of
 * them is offered once there is something here that answers to it.
 */
export const taxFirmScopes = ['read:ledger', 'read:documents', 'read:periods'] as const

export type TaxFirmScope = (typeof taxFirmScopes)[number]

export const taxFirmScopeWords: Readonly<
  Record<TaxFirmScope, { readonly label: string; readonly about: string }>
> = {
  'read:ledger': {
    label: 'Journal und offene Posten',
    about: 'Buchungen, Konten, Salden und was Kunden noch schulden oder Lieferanten noch bekommen.',
  },
  'read:documents': {
    label: 'Belege',
    about: 'Ausgestellte Rechnungen und Eingangsrechnungen mit ihren Dateien.',
  },
  'read:periods': {
    label: 'Monate und Voranmeldung',
    about: 'Welche Monate festgeschrieben sind und die Werte der Umsatzsteuer-Voranmeldung.',
  },
}

/** How long an invitation is good for. */
export const invitationHours = 24

/** How long a connection lives that nobody renews: longer than a quarter. */
export const renewalDays = 90

/** Where a connection stands. */
export type TaxFirmState = 'invited' | 'lapsed' | 'connected' | 'idle' | 'ended'

export interface TaxFirmMoments {
  readonly invitedUntil: Date
  readonly connectedAt: Date | null
  /** When the hub last fetched a token. */
  readonly renewedAt: Date | null
  readonly endedAt: Date | null
}

/** Whether a connection last renewed then is over for want of it. */
export function renewalOverdue(renewedAt: Date, now: Date): boolean {
  return now.getTime() - renewedAt.getTime() >= renewalDays * 86_400_000
}

export function taxFirmState(firm: TaxFirmMoments, now: Date): TaxFirmState {
  if (firm.endedAt !== null) {
    return 'ended'
  }

  if (firm.connectedAt === null) {
    return firm.invitedUntil > now ? 'invited' : 'lapsed'
  }

  return renewalOverdue(firm.renewedAt ?? firm.connectedAt, now) ? 'idle' : 'connected'
}

/** What is wrong with the name and the scopes of an invitation, or null. */
export function taxFirmProblem(name: string, scopes: readonly string[]): string | null {
  if (name.trim() === '') {
    return 'Der Name der Kanzlei fehlt.'
  }

  if (name.trim().length > 200) {
    return 'Der Name der Kanzlei hat höchstens 200 Zeichen.'
  }

  if (scopes.some((scope) => !(taxFirmScopes as readonly string[]).includes(scope))) {
    return 'Eine der Freigaben gibt es nicht.'
  }

  return scopes.length === 0 ? 'Mindestens eine Freigabe gehört dazu.' : null
}
