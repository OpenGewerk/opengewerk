import {
  focusManager,
  onlineManager,
  QueryClient,
  QueryClientProvider,
} from '@tanstack/react-query'
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, type Mock, vi } from 'vitest'

import { aTenant, signedIn, standInServer } from '../in-frame.js'
import type { StandIn } from '../in-frame.js'
import { InRouter } from '../in-router.js'
import { InProbe } from '../probe-application.js'
import {
  type DeadlineKindView,
  deadlinePagePath,
  type DeadlinePageView,
  deadlineTablePath,
  type DeadlineView,
} from './deadline-requests.js'
import { DeadlineSettingsScreen } from './deadline-settings.js'
import { DeadlineListScreen, type DeadlineOwnDone } from './deadlines.js'

/**
 * The list of deadlines and their settings, in an application that is
 * nobody's: at the desk of the probe application a parcel is to be picked up
 * within a week, and the fire doors of a house are checked every six months.
 * The probe application keeps the number of a parcel beside its deadline, and
 * shows it as a column of its own.
 */

let server: StandIn
let afterChange: Mock<() => void>

interface ProbeDeadline extends DeadlineView {
  readonly parcelNumber: string | null
}

const pickup: DeadlineKindView = {
  key: 'parcel.pickup',
  title: 'Abholung eines Pakets',
  about: 'Ein Paket am Empfang wird binnen einer Woche abgeholt.',
  source: 'parcel',
  actions: ['reminder'],
  responsible: 'source',
  intervalDays: 7,
  intervalMonths: null,
  leadDays: 1,
  setting: { intervalDays: null, intervalMonths: null, leadDays: null, responsibleUserId: null },
}

const doors: DeadlineKindView = {
  key: 'door.check',
  title: 'Prüfung der Brandschutztüren',
  about: 'Die Türen eines Hauses werden alle sechs Monate geprüft.',
  source: 'door',
  actions: ['note'],
  responsible: 'lead',
  intervalDays: null,
  intervalMonths: 6,
  leadDays: 14,
  setting: { intervalDays: null, intervalMonths: null, leadDays: null, responsibleUserId: null },
}

function aDeadline(over: Partial<ProbeDeadline> = {}): ProbeDeadline {
  return {
    id: 'd-1',
    kind: 'parcel.pickup',
    kindTitle: 'Abholung eines Pakets',
    status: 'open',
    anchorOn: '2026-09-22',
    dueOn: '2026-09-29',
    remindOn: '2026-09-28',
    leadDays: 1,
    ownLeadDays: null,
    responsible: { userId: 'u-2', name: 'Max Mitglied' },
    ownResponsibleUserId: null,
    source: { label: 'Paket P-0042' },
    remindedFor: null,
    remindedAt: null,
    closedAt: null,
    closedBy: null,
    parcelNumber: 'P-0042',
    ...over,
  }
}

/** The address of the first page of open deadlines, narrowed by nothing. */
const firstPage = '/deadlines?status=open&limit=50'

/** A page of the list as the server answers it: by default all there are. */
function aPage(
  rows: readonly ProbeDeadline[],
  total: number | null = rows.length,
  more = false,
): DeadlinePageView<ProbeDeadline> {
  return { rows, total, more }
}

const people = () => ({
  me: 'u-1',
  people: [
    { userId: 'u-1', name: 'Lea Leitung', active: true },
    { userId: 'u-2', name: 'Max Mitglied', active: true },
    { userId: 'u-3', name: 'Gesa Gesperrt', active: false },
  ],
})

function inScreen(node: React.ReactNode) {
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <InProbe>
        <InRouter at="/fristen">{node}</InRouter>
      </InProbe>
    </QueryClientProvider>,
  )
}

function asked(path: string): number {
  return server.heard.filter((call) => call.method === 'GET' && call.path === path).length
}

function list(table?: boolean, ownDone?: DeadlineOwnDone<ProbeDeadline>) {
  inScreen(
    <DeadlineListScreen<ProbeDeadline, DeadlineKindView>
      {...(table === undefined ? {} : { table })}
      {...(ownDone === undefined ? {} : { ownDone })}
      rights={{ read: 'deadlines.read', write: 'deadlines.write' }}
      words={{
        sub: 'Was am Empfang fällig wird.',
        searchPlaceholder: 'Paket, Haus …',
        emptyOpen: 'Gerade wartet kein Paket.',
      }}
      usePeople={people}
      source={{
        href: (deadline) => (deadline.parcelNumber ? `/pakete/${deadline.parcelNumber}` : null),
        name: (deadline) => deadline.source.label,
      }}
      columns={[
        {
          header: 'Paketnummer',
          className: 'w-[120px] min-w-[100px]',
          text: (deadline) => deadline.parcelNumber,
          cell: (deadline) =>
            deadline.parcelNumber ? <strong>{deadline.parcelNumber}</strong> : null,
        },
      ]}
      filters={[
        {
          key: 'house',
          label: 'Nach Haus filtern',
          all: 'Alle Häuser',
          width: 'w-[150px]',
          options: [
            { value: 'h-1', label: 'Haus Ost' },
            { value: 'h-2', label: 'Haus West' },
          ],
        },
      ]}
      cardFacts={(deadline) =>
        deadline.parcelNumber ? <span>Paket: {deadline.parcelNumber}</span> : null
      }
      responsibleLabel={(kind) => (kind.responsible === 'lead' ? 'Die Leitung' : 'Wer es annahm')}
      anchorWords={(kind) => (kind.source === 'door' ? 'der letzten Prüfung' : 'dem Eingang')}
      afterChange={afterChange}
    />,
  )
}

function settings() {
  inScreen(
    <DeadlineSettingsScreen<DeadlineKindView>
      rights={{ write: 'settings.write' }}
      usePeople={people}
      responsibleLabel={(kind) => (kind.responsible === 'lead' ? 'Die Leitung' : 'Wer es annahm')}
      intervalWords={(kind) =>
        kind.source === 'door'
          ? { label: 'Prüfung alle', hint: 'Gezählt ab der letzten Prüfung.' }
          : { label: 'Abholung binnen', hint: 'Gezählt ab dem Eingang.' }
      }
      actionsSentence={(kind) => `Bei Fälligkeit: ${kind.actions.join(', ')}.`}
      badge={(kind) => (kind.source === 'door' ? <span>Haus</span> : null)}
      note="Eine einzelne Frist bekommt in der Liste einen eigenen Vorlauf."
    />,
  )
}

/** A phone: less than 600 pixels, where each deadline is a box instead of a row. */
function onAPhone() {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }))
}

function rightsOf(...rights: string[]) {
  signedIn(server, [aTenant({ roles: ['lead'], roleLabels: ['Leitung'], rights })], {
    name: 'Lea Leitung',
    email: 'lea@nord.example.de',
  })
}

beforeEach(() => {
  server = standInServer()
  afterChange = vi.fn<() => void>()
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-09-30T10:00:00Z') })
  rightsOf('deadlines.read', 'deadlines.write', 'settings.write')
  server.answer('GET', firstPage, aPage([]))
  server.answer('GET', '/deadlines/kinds', [pickup, doors])
  server.answer('GET', '/settings/deadlines', [pickup, doors])
  server.answer('GET', '/deadlines/run', {
    succeededAt: '2026-09-30T09:59:00Z',
    failedAt: null,
    behind: false,
  })
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('the list of deadlines', () => {
  it('shows what is due with the column of the application, the way to the source and late ones marked', async () => {
    server.answer(
      'GET',
      firstPage,
      aPage([
        aDeadline(),
        aDeadline({
          id: 'd-2',
          dueOn: '2026-10-08',
          remindOn: '2026-10-07',
          parcelNumber: null,
          source: { label: 'Paket ohne Nummer' },
        }),
      ]),
    )
    list()

    const table = await screen.findByRole('table', { name: 'Fristen' })

    expect(within(table).getByRole('columnheader', { name: 'Paketnummer' })).toBeTruthy()
    expect(within(table).getByText('P-0042').tagName).toBe('STRONG')
    expect(within(table).getByRole('link', { name: 'Paket P-0042' }).getAttribute('href')).toBe(
      '/pakete/P-0042',
    )
    expect(within(table).queryByRole('link', { name: 'Paket ohne Nummer' })).toBeNull()
    expect(within(table).getByText('überfällig')).toBeTruthy()
    expect(screen.getByText('2 offen')).toBeTruthy()
    expect(screen.getByText('Was am Empfang fällig wird.')).toBeTruthy()
  })

  it('asks for the record of the application instead of "Erledigt", where a deadline ends with one', async () => {
    server.answer(
      'GET',
      firstPage,
      aPage([aDeadline(), aDeadline({ id: 'd-2', parcelNumber: 'P-9', source: { label: 'P-9' } })]),
    )
    const ends = vi.fn<(deadline: ProbeDeadline) => void>()
    const ownDone = (label: string | null): DeadlineOwnDone<ProbeDeadline> => ({
      applies: (deadline) => deadline.parcelNumber === 'P-9',
      label,
      dialog: (deadline, on) => (
        <div role="dialog" aria-label={`Unterschrift zu ${String(deadline.parcelNumber)}`}>
          <button
            type="button"
            onClick={() => {
              ends(deadline)
              on.onDone()
              on.onClose()
            }}
          >
            Unterschrieben
          </button>
        </div>
      ),
    })

    list(undefined, ownDone('Unterschrift'))

    const table = await screen.findByRole('table', { name: 'Fristen' })
    const user = userEvent.setup()

    expect(within(table).getAllByRole('button', { name: 'Erledigt' })).toHaveLength(1)
    await user.click(within(table).getByRole('button', { name: 'Unterschrift' }))

    const before = asked(firstPage)

    // At the screen and not in the row, whose cell would set its text.
    expect(within(table).queryByRole('dialog')).toBeNull()
    await user.click(await screen.findByRole('button', { name: 'Unterschrieben' }))

    expect(ends).toHaveBeenCalledWith(expect.objectContaining({ id: 'd-2' }))
    expect(afterChange).toHaveBeenCalledOnce()
    expect(screen.queryByRole('dialog')).toBeNull()
    await waitFor(() => {
      expect(asked(firstPage)).toBeGreaterThan(before)
    })
    expect(server.heard.filter((call) => call.method === 'POST')).toEqual([])
  })

  it('asks for that record from the card of the deadline as well, which then closes', async () => {
    server.answer('GET', firstPage, aPage([aDeadline({ parcelNumber: 'P-9' })]))
    list(undefined, {
      applies: () => true,
      label: 'Unterschrift',
      dialog: (_deadline, on) => (
        <button
          type="button"
          onClick={() => {
            on.onDone()
            on.onClose()
          }}
        >
          Unterschrieben
        </button>
      ),
    })

    const user = userEvent.setup()

    await user.click(await screen.findByRole('button', { name: /^Frist zu .* ändern$/ }))

    const card = screen.getByRole('button', { name: 'Speichern' }).closest('section')

    if (card === null) {
      throw new Error('The card of the deadline is no section')
    }

    expect(within(card).queryByRole('button', { name: 'Als erledigt markieren' })).toBeNull()
    await user.click(within(card).getByRole('button', { name: 'Unterschrift' }))
    await user.click(await screen.findByRole('button', { name: 'Unterschrieben' }))

    expect(screen.queryByRole('button', { name: 'Speichern' })).toBeNull()
    expect(afterChange).toHaveBeenCalledOnce()
  })

  it('offers neither for a deadline whose record the person may not write', async () => {
    server.answer('GET', firstPage, aPage([aDeadline({ parcelNumber: 'P-9' })]))
    list(undefined, { applies: () => true, label: null, dialog: () => null })

    const table = await screen.findByRole('table', { name: 'Fristen' })

    expect(
      within(table)
        .getAllByRole('button')
        .map((button) => button.textContent),
    ).toEqual(['Ändern'])
  })

  it('asks the server for a page narrowed by the kind, the filters of the application, the person and the search', async () => {
    const narrowed =
      '/deadlines?status=open&kind=door.check&person=u-2&search=Tor&house=h-1&limit=50'

    server.answer('GET', firstPage, aPage([aDeadline()]))
    server.answer(
      'GET',
      narrowed,
      aPage([aDeadline({ id: 'd-2', source: { label: 'Paket am Tor' } })], null),
    )
    list()

    await screen.findByRole('table', { name: 'Fristen' })
    const user = userEvent.setup()
    await user.selectOptions(screen.getByLabelText('Nach Art filtern'), 'door.check')
    await user.selectOptions(screen.getByLabelText('Nach Haus filtern'), 'h-1')
    await user.selectOptions(screen.getByLabelText('Nach Person filtern'), 'u-2')
    await user.type(screen.getByLabelText('Fristen durchsuchen'), 'Tor')

    expect(await screen.findByText('Paket am Tor')).toBeTruthy()
    expect(asked(narrowed)).toBeGreaterThan(0)
  })

  it('is offered as a table where the application says so, at the address of what it is narrowed by', async () => {
    expect(
      deadlineTablePath({
        status: 'all',
        kind: 'door.check',
        person: 'u-2',
        search: ' Tor ',
        filters: { house: 'h-1', street: '' },
        offset: 50,
      }),
    ).toBe('/deadlines/table?status=all&kind=door.check&person=u-2&search=Tor&house=h-1')

    server.answer('GET', firstPage, aPage([aDeadline()]))
    list(true)

    await screen.findByRole('table', { name: 'Fristen' })
    expect(screen.getByRole('button', { name: /Als Tabelle/ })).toBeTruthy()
  })

  it('is no table where the application offers none', async () => {
    server.answer('GET', firstPage, aPage([aDeadline()]))
    list()

    await screen.findByRole('table', { name: 'Fristen' })
    expect(screen.queryByRole('button', { name: /Als Tabelle/ })).toBeNull()
  })

  it('asks for the late ones at the address an application counts them with', () => {
    expect(deadlinePagePath({ status: 'open', late: true, limit: 1 })).toBe(
      '/deadlines?status=open&late=true&limit=1',
    )
  })

  it('loads the next page, and says how many of how many it shows', async () => {
    server.answer('GET', firstPage, aPage([aDeadline()], 2, true))
    server.answer(
      'GET',
      '/deadlines?status=open&offset=1&limit=50',
      aPage([aDeadline({ id: 'd-2', source: { label: 'Paket am Tor' } })], 2),
    )
    list()

    expect(await screen.findByText('1 von 2')).toBeTruthy()
    expect(screen.getByText('2 offen')).toBeTruthy()

    await userEvent.setup().click(screen.getByRole('button', { name: 'Weitere laden' }))

    expect(await screen.findByText('Paket am Tor')).toBeTruthy()
    expect(screen.getByText('2 von 2')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Weitere laden' })).toBeNull()
  })

  it('names no number narrowed to a person, and offers nobody who cannot sign in', async () => {
    server.answer('GET', firstPage, aPage([aDeadline()], 2, true))
    server.answer(
      'GET',
      '/deadlines?status=open&person=u-2&limit=50',
      aPage([aDeadline()], null, true),
    )
    list()

    await screen.findByText('2 offen')
    const choice = screen.getByLabelText('Nach Person filtern')

    expect(within(choice).queryByRole('option', { name: 'Gesa Gesperrt' })).toBeNull()

    await userEvent.setup().selectOptions(choice, 'u-2')

    await waitFor(() => {
      expect(screen.queryByText(/^\d+ offen$/)).toBeNull()
    })
    expect(screen.queryByText(/\d von \d/)).toBeNull()
    expect(screen.getByRole('button', { name: 'Weitere laden' })).toBeTruthy()
  })

  it('says on the card how far the day lies after its anchor, in months for a kind that counts them', async () => {
    server.answer(
      'GET',
      firstPage,
      aPage([
        aDeadline({
          id: 'd-3',
          kind: 'door.check',
          kindTitle: 'Prüfung der Brandschutztüren',
          anchorOn: '2026-04-15',
          dueOn: '2026-10-15',
          remindOn: '2026-10-01',
          leadDays: 14,
          parcelNumber: null,
          source: { label: 'Haus Ost' },
        }),
      ]),
    )
    list()

    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'Frist zu Haus Ost ändern' }))

    expect(
      await screen.findByText(/6 Monate nach der letzten Prüfung am 15\.04\.2026/),
    ).toBeTruthy()
    expect(
      within(screen.getByLabelText('Verantwortlich')).getByRole('option', {
        name: 'Wie die Art vorgibt: Die Leitung',
      }),
    ).toBeTruthy()
  })

  it('shows what the application says about the record on the card, and offers nobody blocked', async () => {
    server.answer('GET', firstPage, aPage([aDeadline()]))
    list()

    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'Frist zu Paket P-0042 ändern' }))

    expect(await screen.findByText('Paket: P-0042')).toBeTruthy()
    expect(screen.getByText(/7 Tage nach dem Eingang am 22\.09\.2026/)).toBeTruthy()
    await waitFor(() => {
      expect(
        within(screen.getByLabelText('Verantwortlich')).getByRole('option', {
          name: 'Lea Leitung (du)',
        }),
      ).toBeTruthy()
    })
    expect(
      within(screen.getByLabelText('Verantwortlich')).queryByRole('option', {
        name: 'Gesa Gesperrt',
      }),
    ).toBeNull()
  })

  it('says when the engine failed the last time', async () => {
    server.answer('GET', '/deadlines/run', {
      succeededAt: '2026-09-30T08:00:00Z',
      failedAt: '2026-09-30T09:00:00Z',
      behind: true,
    })
    list()

    const alert = await screen.findByRole('alert')

    expect(alert.textContent).toMatch(/Der letzte Abgleich der Fristen am .* ist gescheitert\./)
    expect(alert.textContent).toContain('Wer die Instanz betreibt')
  })

  it('says what may be missing after a pass that failed, and not that nothing happened', async () => {
    server.answer('GET', '/deadlines/run', {
      succeededAt: '2026-09-30T08:00:00Z',
      failedAt: '2026-09-30T09:00:00Z',
      behind: true,
    })
    list()

    const said = (await screen.findByRole('alert')).textContent

    // A pass that fails over one reminder has written the deadlines before it
    // and made every other reminder.
    expect(said).toContain(
      'Bis der Abgleich wieder durchläuft, können neue Fristen fehlen und Erinnerungen ausbleiben.',
    )
    expect(said).not.toMatch(/entsteht keine neue Frist|wird an keine\s+erinnert/)
  })

  it('says when the engine has not gone through for too long, or never', async () => {
    server.answer('GET', '/deadlines/run', {
      succeededAt: '2026-09-29T10:00:00Z',
      failedAt: null,
      behind: true,
    })
    list()

    expect((await screen.findByRole('alert')).textContent).toMatch(
      /Die Fristen wurden zuletzt am .* abgeglichen\./,
    )
  })

  it('says that the deadlines were never gone through, when that is so', async () => {
    server.answer('GET', '/deadlines/run', { succeededAt: null, failedAt: null, behind: true })
    list()

    expect((await screen.findByRole('alert')).textContent).toContain(
      'Die Fristen wurden noch nie abgeglichen.',
    )
  })

  it('says nothing about the engine while all is well', async () => {
    server.answer('GET', firstPage, aPage([aDeadline()]))
    list()

    await screen.findByRole('table', { name: 'Fristen' })
    await waitFor(() => {
      expect(server.heard.some((call) => call.path === '/deadlines/run')).toBe(true)
    })
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('shows nothing and asks for nothing without the right to read', async () => {
    rightsOf('settings.write')
    list()

    expect(await screen.findByText('Fristen sehen darf dieser Zugang nicht.')).toBeTruthy()
    expect(server.heard.some((call) => call.path.startsWith('/deadlines'))).toBe(false)
  })

  it('offers nothing to press without the right to decide', async () => {
    rightsOf('deadlines.read')
    server.answer('GET', firstPage, aPage([aDeadline()]))
    list()

    // The list is only asked for once the rights are known, so the table
    // stands for an answer that says what this access may do.
    const table = await screen.findByRole('table', { name: 'Fristen' })

    expect(within(table).getByText('Max Mitglied')).toBeTruthy()
    expect(within(table).queryByRole('button', { name: 'Erledigt' })).toBeNull()
    expect(within(table).queryByRole('button', { name: /ändern$/ })).toBeNull()
  })

  it('asks for the deadlines anew once one is done, and lets the application follow up', async () => {
    server.answer('GET', firstPage, aPage([aDeadline()]))
    server.answer('POST', '/deadlines/d-1/done', aDeadline({ status: 'done' }))
    list()

    const table = await screen.findByRole('table', { name: 'Fristen' })
    const user = userEvent.setup()
    await user.click(within(table).getByRole('button', { name: 'Erledigt' }))

    await waitFor(() => {
      expect(afterChange).toHaveBeenCalledTimes(1)
    })
    await waitFor(() => {
      expect(asked(firstPage)).toBe(2)
    })
  })

  it('does not follow up on a change the server refused', async () => {
    server.answer('GET', firstPage, aPage([aDeadline()]))
    server.answer('POST', '/deadlines/d-1/done', { message: 'Die Frist ist schon erledigt.' }, 409)
    list()

    const table = await screen.findByRole('table', { name: 'Fristen' })
    const user = userEvent.setup()
    await user.click(within(table).getByRole('button', { name: 'Erledigt' }))

    // Said where everybody sees it, and the list read again.
    expect((await screen.findByRole('alert')).className).not.toContain('sr-only')
    expect(afterChange).not.toHaveBeenCalled()
    await waitFor(() => {
      expect(asked(firstPage)).toBe(2)
    })
  })

  it.each(['in its row', 'on its card'])(
    'still says that a deadline was refused %s once it is behind what is loaded',
    async (where) => {
      server.answer('GET', firstPage, aPage([aDeadline()]))
      server.answer('POST', '/deadlines/d-1/done', { message: 'Die Frist ist jetzt später.' }, 409)
      list()

      const user = userEvent.setup()

      if (where === 'on its card') {
        await user.click(
          await screen.findByRole('button', { name: 'Frist zu Paket P-0042 ändern' }),
        )
      }

      const table = await screen.findByRole('table', { name: 'Fristen' })

      // Moved far back, it is on none of the pages the list has.
      server.answer('GET', firstPage, aPage([]))
      await user.click(
        where === 'on its card'
          ? screen.getByRole('button', { name: 'Als erledigt markieren' })
          : within(table).getByRole('button', { name: 'Erledigt' }),
      )

      await waitFor(() => {
        expect(screen.queryByRole('table', { name: 'Fristen' })).toBeNull()
      })
      expect((await screen.findByRole('alert')).textContent).toBe(
        'Abholung eines Pakets, Paket P-0042: Die Frist ist jetzt später.',
      )
      // Gone with the next thing somebody does.
      await user.type(screen.getByLabelText('Fristen durchsuchen'), 'x')
      expect(screen.queryByRole('alert')).toBeNull()
    },
  )

  it('shows the day a deadline moved to on its card, once it was refused for the old one', async () => {
    server.answer('GET', firstPage, aPage([aDeadline({ dueOn: '2037-03-09' })]))
    server.answer('POST', '/deadlines/d-1/done', { message: 'Die Frist ist jetzt später.' }, 409)
    list()

    const user = userEvent.setup()

    await user.click(await screen.findByRole('button', { name: 'Frist zu Paket P-0042 ändern' }))
    expect(screen.getByText('09.03.2037', { selector: 'strong' })).toBeTruthy()
    server.answer('GET', firstPage, aPage([aDeadline({ dueOn: '2037-03-16' })]))
    await user.click(screen.getByRole('button', { name: 'Als erledigt markieren' }))

    expect(await screen.findByText('16.03.2037', { selector: 'strong' })).toBeTruthy()
    expect(screen.getByText('Die Frist ist jetzt später.')).toBeTruthy()
    expect(afterChange).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: 'Als erledigt markieren' }))
    await waitFor(() => {
      expect(
        server.heard.filter((call) => call.method === 'POST').map((call) => call.body),
      ).toEqual([{ dueOn: '2037-03-09' }, { dueOn: '2037-03-16' }])
    })
  })

  it('sends only what was changed on the card, also after somebody else changed the deadline', async () => {
    const own = { ownLeadDays: 2, ownResponsibleUserId: 'u-1' }
    const theirs = { ownLeadDays: 9, ownResponsibleUserId: 'u-2' }
    const user = userEvent.setup()
    const sent = () =>
      server.heard.filter((call) => call.method === 'PATCH').map((call) => call.body)
    /** The card, read again behind a refusal with what somebody else chose meanwhile. */
    const reread = async () => {
      server.answer('GET', firstPage, aPage([aDeadline(theirs)]))
      await user.click(screen.getByRole('button', { name: 'Als erledigt markieren' }))
      await screen.findByText('Die Frist ist jetzt später.')
    }

    server.answer('GET', firstPage, aPage([aDeadline(own)]))
    server.answer('POST', '/deadlines/d-1/done', { message: 'Die Frist ist jetzt später.' }, 409)
    server.answer('PATCH', '/deadlines/d-1', aDeadline())
    list()
    await user.click(await screen.findByRole('button', { name: 'Frist zu Paket P-0042 ändern' }))
    await user.clear(screen.getByLabelText('Vorlauf in Tagen'))
    await user.type(screen.getByLabelText('Vorlauf in Tagen'), '5')
    await reread()
    // The field nobody touched shows who is responsible by now.
    await waitFor(() => {
      expect(screen.getByLabelText<HTMLSelectElement>('Verantwortlich').value).toBe('u-2')
    })
    expect(screen.getByLabelText<HTMLInputElement>('Vorlauf in Tagen').value).toBe('5')
    await user.click(screen.getByRole('button', { name: 'Speichern' }))
    await waitFor(() => {
      expect(sent()).toEqual([{ leadDays: 5 }])
    })

    // The other way round, with the person chosen and the lead moved by somebody else.
    server.answer('GET', firstPage, aPage([aDeadline(own)]))
    cleanup()
    list()
    await user.click(await screen.findByRole('button', { name: 'Frist zu Paket P-0042 ändern' }))
    await user.selectOptions(screen.getByLabelText('Verantwortlich'), '')
    await reread()
    await waitFor(() => {
      expect(screen.getByLabelText<HTMLInputElement>('Vorlauf in Tagen').value).toBe('9')
    })
    await user.click(screen.getByRole('button', { name: 'Speichern' }))
    await waitFor(() => {
      expect(sent()).toEqual([{ leadDays: 5 }, { responsibleUserId: null }])
    })
  })

  it.each([
    ['sends a lead set back again where the answer to it got lost', 503, [7, 2]],
    ['has nothing to send for a lead set back after a refusal', 422, [7]],
  ])('%s (opengewerk#1522)', async (_, status, leads) => {
    server.answer('GET', firstPage, aPage([aDeadline({ ownLeadDays: 2 })]))
    server.answer('PATCH', '/deadlines/d-1', { message: 'Gerade nicht.' }, status)
    list()

    const user = userEvent.setup()
    const lead = () => screen.getByLabelText<HTMLInputElement>('Vorlauf in Tagen')
    const save = () => screen.getByRole<HTMLButtonElement>('button', { name: 'Speichern' })

    await user.click(await screen.findByRole('button', { name: 'Frist zu Paket P-0042 ändern' }))
    await user.clear(lead())
    await user.type(lead(), '7')
    await user.click(save())
    expect(await screen.findByText('Gerade nicht.')).toBeTruthy()
    server.answer('PATCH', '/deadlines/d-1', aDeadline({ ownLeadDays: 2 }))
    await user.clear(lead())
    await user.type(lead(), '2')
    expect(save().disabled).toBe(leads.length === 1)
    await user.click(save())
    await waitFor(() => {
      expect(
        server.heard.filter((call) => call.method === 'PATCH').map((call) => call.body),
      ).toEqual(leads.map((leadDays) => ({ leadDays })))
    })
  })

  it.each([
    ['sends the person set back again where the answer got lost', 503, ['u-1', null]],
    ['has nothing to send for the person set back after a refusal', 422, ['u-1']],
  ])('%s (opengewerk#1522)', async (_, status, people) => {
    server.answer('GET', firstPage, aPage([aDeadline()]))
    server.answer('PATCH', '/deadlines/d-1', { message: 'Gerade nicht.' }, status)
    list()

    const user = userEvent.setup()
    const person = () => screen.getByLabelText<HTMLSelectElement>('Verantwortlich')
    const save = () => screen.getByRole<HTMLButtonElement>('button', { name: 'Speichern' })

    await user.click(await screen.findByRole('button', { name: 'Frist zu Paket P-0042 ändern' }))
    await waitFor(() => {
      expect([...person().options].map((option) => option.value)).toContain('u-1')
    })
    await user.selectOptions(person(), 'u-1')
    await user.click(save())
    expect(await screen.findByText('Gerade nicht.')).toBeTruthy()
    server.answer('PATCH', '/deadlines/d-1', aDeadline())
    await user.selectOptions(person(), '')
    expect(save().disabled).toBe(people.length === 1)
    await user.click(save())
    await waitFor(() => {
      expect(
        server.heard.filter((call) => call.method === 'PATCH').map((call) => call.body),
      ).toEqual(people.map((responsibleUserId) => ({ responsibleUserId })))
    })
  })

  it.each([
    ['after the answer got lost', false],
    ['before the answer was given up', true],
  ])('sends a lead once only where the list said it %s (opengewerk#1522)', async (_, early) => {
    const reads = () => server.heard.filter((call) => call.path === firstPage).length

    server.answer('GET', firstPage, aPage([aDeadline({ ownLeadDays: 2 })]))
    server.answer('PATCH', '/deadlines/d-1', { message: 'Gerade nicht.' }, 503)
    list()

    const user = userEvent.setup()
    const person = () => screen.getByLabelText<HTMLSelectElement>('Verantwortlich')
    const answered = globalThis.fetch

    await user.click(await screen.findByRole('button', { name: 'Frist zu Paket P-0042 ändern' }))
    await waitFor(() => {
      expect([...person().options].map((option) => option.value)).toContain('u-1')
    })
    await user.clear(screen.getByLabelText('Vorlauf in Tagen'))
    await user.type(screen.getByLabelText('Vorlauf in Tagen'), '7')
    // It came through, and the list says so.
    server.answer('GET', firstPage, aPage([aDeadline({ ownLeadDays: 7 })]))
    vi.stubGlobal('fetch', async (path: string, init?: RequestInit) => {
      if (early && init?.method === 'PATCH') {
        const before = reads()

        focusManager.setFocused(false)
        focusManager.setFocused(true)
        await waitFor(() => {
          expect(reads()).toBeGreaterThan(before)
        })
        await new Promise((resolve) => setTimeout(resolve, 20))
      }

      return answered(path, init)
    })

    const before = reads()

    await user.click(screen.getByRole('button', { name: 'Speichern' }))
    expect(await screen.findByText('Gerade nicht.')).toBeTruthy()
    await waitFor(() => {
      expect(reads()).toBeGreaterThan(before)
    })
    await new Promise((resolve) => setTimeout(resolve, 20))
    server.answer('PATCH', '/deadlines/d-1', aDeadline())
    await user.selectOptions(person(), 'u-1')
    await user.click(screen.getByRole('button', { name: 'Speichern' }))
    await waitFor(() => {
      expect(
        server.heard.filter((call) => call.method === 'PATCH').map((call) => call.body),
      ).toEqual([{ leadDays: 7 }, { responsibleUserId: 'u-1' }])
    })
  })

  it('opens the card again with what came through where the answer got lost (opengewerk#1522)', async () => {
    server.answer('GET', firstPage, aPage([aDeadline({ ownLeadDays: 2 })]))
    server.answer('PATCH', '/deadlines/d-1', { message: 'Gerade nicht.' }, 503)
    list()

    const user = userEvent.setup()
    const lead = () => screen.getByLabelText<HTMLInputElement>('Vorlauf in Tagen')
    const open = async () => {
      await user.click(await screen.findByRole('button', { name: 'Frist zu Paket P-0042 ändern' }))
    }

    await open()
    await user.clear(lead())
    await user.type(lead(), '7')
    server.answer('GET', firstPage, aPage([aDeadline({ ownLeadDays: 7 })]))
    await user.click(screen.getByRole('button', { name: 'Speichern' }))
    expect(await screen.findByText('Gerade nicht.')).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Abbrechen' }))
    await open()
    await waitFor(() => {
      expect(lead().value).toBe('7')
    })
  })

  it('says that the list is from before where there is no connection to read it anew either (opengewerk#1522)', async () => {
    server.answer('GET', firstPage, aPage([aDeadline({ ownLeadDays: 2 })]))
    server.answer('PATCH', '/deadlines/d-1', { message: 'Gerade nicht.' }, 503)
    list()

    const user = userEvent.setup()

    await user.click(await screen.findByRole('button', { name: 'Frist zu Paket P-0042 ändern' }))
    await user.type(screen.getByLabelText('Vorlauf in Tagen'), '7')

    const reached = globalThis.fetch

    // The connection goes while the change is on its way.
    vi.stubGlobal('fetch', (path: string, init?: RequestInit) => {
      if (init?.method === 'PATCH') {
        onlineManager.setOnline(false)
      }

      return reached(path, init)
    })

    try {
      await user.click(screen.getByRole('button', { name: 'Speichern' }))
      await screen.findByText('Gerade nicht.')

      // Nothing failed: the reading waits for the connection.
      expect(await screen.findAllByText(/^Der neue Stand ließ sich nicht laden/)).toHaveLength(1)

      onlineManager.setOnline(true)
      await waitFor(() => {
        expect(screen.queryByText(/^Der neue Stand ließ sich nicht laden/)).toBeNull()
      })
    } finally {
      onlineManager.setOnline(true)
    }
  })

  it('keeps the list where neither a change nor the reading after it is answered (opengewerk#1522)', async () => {
    server.answer('GET', firstPage, aPage([aDeadline({ ownLeadDays: 2 })]))
    server.answer('PATCH', '/deadlines/d-1', { message: 'Gerade nicht.' }, 503)
    list()

    const user = userEvent.setup()

    await user.click(await screen.findByRole('button', { name: 'Frist zu Paket P-0042 ändern' }))
    await user.type(screen.getByLabelText('Vorlauf in Tagen'), '7')
    server.answer('GET', firstPage, { message: 'Auch das nicht.' }, 503)
    await user.click(screen.getByRole('button', { name: 'Speichern' }))
    expect(await screen.findByText('Gerade nicht.')).toBeTruthy()
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(server.heard.filter((call) => call.path === firstPage)).toHaveLength(2)
    expect(screen.getByRole('button', { name: 'Frist zu Paket P-0042 ändern' })).toBeTruthy()
    expect(screen.queryByText('Auch das nicht.')).toBeNull()
    expect(await screen.findByText(/^Der neue Stand ließ sich nicht laden/)).toBeTruthy()
  })

  it('says what went wrong also where the deadline has left the list with it (opengewerk#1522)', async () => {
    server.answer('GET', firstPage, aPage([aDeadline({ ownLeadDays: 2 })]))
    server.answer('PATCH', '/deadlines/d-1', { message: 'Gerade nicht.' }, 503)
    list()

    const user = userEvent.setup()

    await user.click(await screen.findByRole('button', { name: 'Frist zu Paket P-0042 ändern' }))
    await user.type(screen.getByLabelText('Vorlauf in Tagen'), '7')
    server.answer('GET', firstPage, aPage([]))
    await user.click(screen.getByRole('button', { name: 'Speichern' }))
    await waitFor(() => {
      expect(screen.queryByLabelText('Vorlauf in Tagen')).toBeNull()
    })
    expect((await screen.findByRole('alert')).textContent).toMatch(/P-0042.*: Gerade nicht\.$/)
  })

  describe.each([
    ['lost save', 'PATCH', '/deadlines/d-1', 503, 'Speichern'],
    ['refusal', 'POST', '/deadlines/d-1/done', 409, 'Als erledigt markieren'],
  ] as const)('read on the card, a %s', (_, method, path, status, press) => {
    it.each([
      ['its card was closed', 'Abbrechen'],
      ['another one was opened', 'Frist zu P-0043 ändern'],
      ['its card was opened anew', 'Frist zu P-0043 ändern', 'Frist zu Paket P-0042 ändern'],
      ...(method === 'PATCH' ? [['it was ended by its own record', 'Unterschrift']] : []),
    ])('says nothing any more once %s (opengewerk#1522)', async (_, button, then = '') => {
      const other = aDeadline({ id: 'd-2', parcelNumber: 'P-0043', source: { label: 'P-0043' } })

      server.answer('GET', firstPage, aPage([aDeadline({ ownLeadDays: 2 }), other]))
      server.answer(method, path, { message: 'Gerade nicht.' }, status)
      list(undefined, {
        // Such a deadline is ended only by its record, and its card offers nothing else.
        applies: (deadline) => deadline.id === 'd-1' && button === 'Unterschrift',
        label: 'Unterschrift',
        dialog: (_deadline, on) => (
          <button
            type="button"
            onClick={() => {
              on.onDone()
              on.onClose()
            }}
          >
            Unterschrieben
          </button>
        ),
      })

      const user = userEvent.setup()

      await user.click(await screen.findByRole('button', { name: 'Frist zu Paket P-0042 ändern' }))
      await user.type(screen.getByLabelText('Vorlauf in Tagen'), '7')
      await user.click(screen.getByRole('button', { name: press }))
      await screen.findByText('Gerade nicht.')

      // It leaves the list later, signed here or ended by a colleague.
      const before = asked(firstPage)

      server.answer('GET', firstPage, aPage([other]))
      await user.click(screen.getAllByRole('button', { name: button })[0]!)

      if (then !== '') {
        await user.click(screen.getByRole('button', { name: then }))
      }

      if (button === 'Unterschrift') {
        await user.click(screen.getByRole('button', { name: 'Unterschrieben' }))
      } else {
        focusManager.setFocused(false)
        focusManager.setFocused(true)
      }

      await waitFor(() => {
        expect(asked(firstPage)).toBeGreaterThan(before)
        expect(screen.queryByRole('button', { name: 'Frist zu Paket P-0042 ändern' })).toBeNull()
      })
      expect(screen.queryByText(/Gerade nicht/)).toBeNull()
    })

    it.each([
      [
        'state',
        async (user: ReturnType<typeof userEvent.setup>) => {
          await user.click(screen.getByRole('button', { name: 'Alle' }))
          await user.click(screen.getByRole('button', { name: 'Offen' }))
        },
      ],
      [
        'kind',
        async (user: ReturnType<typeof userEvent.setup>) => {
          await user.selectOptions(screen.getByLabelText('Nach Art filtern'), 'door.check')
          await user.selectOptions(screen.getByLabelText('Nach Art filtern'), '')
        },
      ],
    ])(
      'says nothing any more once the list was narrowed by %s and its card opened anew (opengewerk#1522)',
      async (_, narrowAndBack) => {
        const mine = aDeadline({ ownLeadDays: 2 })

        for (const narrowed of [
          firstPage,
          '/deadlines?status=all&limit=50',
          '/deadlines?status=open&kind=door.check&limit=50',
        ]) {
          server.answer('GET', narrowed, aPage([mine]))
        }

        server.answer(method, path, { message: 'Gerade nicht.' }, status)
        list()

        const user = userEvent.setup()
        const open = async () => {
          await user.click(
            await screen.findByRole('button', { name: 'Frist zu Paket P-0042 ändern' }),
          )
        }

        await open()
        await user.type(screen.getByLabelText('Vorlauf in Tagen'), '7')
        await user.click(screen.getByRole('button', { name: press }))
        await screen.findByText('Gerade nicht.')
        await narrowAndBack(user)
        await open()

        // A colleague ends it, while the card that is open now has sent nothing.
        const before = asked(firstPage)

        server.answer('GET', firstPage, aPage([]))
        focusManager.setFocused(false)
        focusManager.setFocused(true)
        await waitFor(() => {
          expect(asked(firstPage)).toBeGreaterThan(before)
          expect(screen.queryByRole('button', { name: 'Frist zu Paket P-0042 ändern' })).toBeNull()
        })
        expect(screen.queryByText(/Gerade nicht/)).toBeNull()
      },
    )

    it.each([
      ['its card was closed', 'Abbrechen'],
      ['another one was opened', 'Frist zu P-0043 ändern'],
    ])('still says that a deadline was refused once %s before the answer', async (_, button) => {
      const other = aDeadline({ id: 'd-2', parcelNumber: 'P-0043', source: { label: 'P-0043' } })

      server.answer('GET', firstPage, aPage([aDeadline(), other]))
      server.answer('POST', '/deadlines/d-1/done', { message: 'Die Frist ist jetzt später.' }, 409)
      list()

      const user = userEvent.setup()

      await user.click(await screen.findByRole('button', { name: 'Frist zu Paket P-0042 ändern' }))

      const answered = globalThis.fetch
      let release = () => {}
      const held = new Promise<void>((resolve) => {
        release = resolve
      })

      vi.stubGlobal('fetch', async (path: string, init?: RequestInit) => {
        if (init?.method === 'POST') {
          await held
        }

        return answered(path, init)
      })
      await user.click(screen.getByRole('button', { name: 'Als erledigt markieren' }))
      await user.click(screen.getAllByRole('button', { name: button })[0]!)
      // It is due later by now, and behind what is loaded.
      server.answer('GET', firstPage, aPage([other], 2, true))
      release()
      expect((await screen.findByRole('alert')).textContent).toContain(
        'Die Frist ist jetzt später.',
      )
      expect(screen.queryByRole('button', { name: 'Frist zu Paket P-0042 ändern' })).toBeNull()
    })
  })

  it.each([
    ['saving it', 'PATCH', '/deadlines/d-1', true, 'Speichern'],
    ['ending it on its card', 'POST', '/deadlines/d-1/done', true, 'Als erledigt markieren'],
    ['ending it in its row', 'POST', '/deadlines/d-1/done', false, 'Erledigt'],
  ] as const)(
    'tells the application too where the answer to %s got lost (opengewerk#1522)',
    async (_, method, path, onCard, button) => {
      server.answer('GET', firstPage, aPage([aDeadline({ ownLeadDays: 2 })]))
      server.answer(method, path, { message: 'Gerade nicht.' }, 503)
      list()

      const user = userEvent.setup()
      const change = await screen.findByRole('button', { name: 'Frist zu Paket P-0042 ändern' })

      if (onCard) {
        await user.click(change)
        await user.type(screen.getByLabelText('Vorlauf in Tagen'), '7')
      }

      await user.click(
        within(onCard ? document.body : screen.getByRole('table')).getByRole('button', {
          name: button,
        }),
      )
      await screen.findByText(/Gerade nicht/)
      expect(afterChange).toHaveBeenCalledOnce()
    },
  )

  it.each([
    ['gets lost', 503],
    ['comes', 200],
  ])(
    'leaves the card of another one alone where the answer to a closed one %s late (opengewerk#1522)',
    async (_, status) => {
      const other = aDeadline({ id: 'd-2', parcelNumber: 'P-0043', source: { label: 'P-0043' } })

      server.answer('GET', firstPage, aPage([aDeadline({ ownLeadDays: 2 }), other]))
      server.answer(
        'PATCH',
        '/deadlines/d-1',
        status === 200 ? aDeadline() : { message: 'Gerade nicht.' },
        status,
      )
      list()

      const user = userEvent.setup()

      await user.click(await screen.findByRole('button', { name: 'Frist zu Paket P-0042 ändern' }))
      await user.type(screen.getByLabelText('Vorlauf in Tagen'), '7')

      const answered = globalThis.fetch
      let release = () => {}
      const held = new Promise<void>((resolve) => {
        release = resolve
      })

      vi.stubGlobal('fetch', async (path: string, init?: RequestInit) => {
        if (init?.method === 'PATCH') {
          await held
        }

        return answered(path, init)
      })
      await user.click(screen.getByRole('button', { name: 'Speichern' }))
      await user.click(screen.getByRole('button', { name: 'Abbrechen' }))
      await user.click(screen.getByRole('button', { name: 'Frist zu P-0043 ändern' }))
      await user.type(screen.getByLabelText('Vorlauf in Tagen'), '9')

      // By the time the answer is there, the first one is no longer in the list.
      server.answer('GET', firstPage, aPage([other]))
      release()
      await waitFor(() => {
        expect(screen.queryByRole('button', { name: 'Frist zu Paket P-0042 ändern' })).toBeNull()
      })
      // Left before it was answered, nobody has read on it what came of it.
      expect(screen.queryAllByText(/P-0042: Gerade nicht\.$/)).toHaveLength(status === 503 ? 1 : 0)
      expect(screen.getByLabelText<HTMLInputElement>('Vorlauf in Tagen').value).toBe('9')
    },
  )

  it('leaves the card alone that was opened again before the answer to the first one came (opengewerk#1522)', async () => {
    const first = aDeadline({ ownLeadDays: 2 })

    server.answer('GET', firstPage, aPage([first]))
    server.answer('PATCH', '/deadlines/d-1', first)
    list()

    const user = userEvent.setup()
    const change = () => screen.getByRole('button', { name: 'Frist zu Paket P-0042 ändern' })
    const days = () => screen.getByLabelText<HTMLInputElement>('Vorlauf in Tagen')

    await screen.findByRole('button', { name: 'Frist zu Paket P-0042 ändern' })
    await user.click(change())
    await user.clear(days())
    await user.type(days(), '7')

    const answered = globalThis.fetch
    let release = () => {}
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    let readAgain = false

    vi.stubGlobal('fetch', async (path: string, init?: RequestInit) => {
      if (init?.method === 'PATCH') {
        await held
        readAgain = true
      }

      return answered(path, init)
    })
    await user.click(screen.getByRole('button', { name: 'Speichern' }))
    await user.click(screen.getByRole('button', { name: 'Abbrechen' }))
    await user.click(change())
    await user.clear(days())
    await user.type(days(), '9')
    release()
    await waitFor(() => {
      expect(readAgain).toBe(true)
    })
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)))
    expect(days().value).toBe('9')
  })

  it('still says why one deadline was refused once another one is saved (opengewerk#1522)', async () => {
    const other = aDeadline({ id: 'd-2', parcelNumber: 'P-0043', source: { label: 'P-0043' } })

    server.answer('GET', firstPage, aPage([aDeadline({}), other]))
    server.answer('POST', '/deadlines/d-1/done', { message: 'Die erste nicht.' }, 409)
    server.answer('PATCH', '/deadlines/d-2', {})
    list()

    const user = userEvent.setup()
    const answered = globalThis.fetch
    let release = () => {}
    const held = new Promise<void>((resolve) => {
      release = resolve
    })

    vi.stubGlobal('fetch', async (path: string, init?: RequestInit) => {
      if (init?.method === 'POST') {
        await held
      }

      return answered(path, init)
    })
    await user.click(await screen.findByRole('button', { name: 'Frist zu Paket P-0042 ändern' }))
    await user.click(screen.getByRole('button', { name: 'Als erledigt markieren' }))
    // The answer comes only once the other card is open, so nobody has read it yet.
    await user.click(screen.getByRole('button', { name: 'Frist zu P-0043 ändern' }))
    server.answer('GET', firstPage, aPage([other]))
    release()
    expect(await screen.findByText(/Die erste nicht\./)).toBeTruthy()
    await user.type(screen.getByLabelText('Vorlauf in Tagen'), '9')
    await user.click(screen.getByRole('button', { name: 'Speichern' }))
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: 'Speichern' })).toBeNull()
    })
    expect(await screen.findByText(/Die erste nicht\./)).toBeTruthy()
  })

  it('still says why one was refused once the refusal of another one comes late (opengewerk#1522)', async () => {
    const other = aDeadline({ id: 'd-2', parcelNumber: 'P-0043', source: { label: 'P-0043' } })

    server.answer('GET', firstPage, aPage([aDeadline({}), other]))
    server.answer('POST', '/deadlines/d-1/done', { message: 'Die erste nicht.' }, 409)
    server.answer('POST', '/deadlines/d-2/done', { message: 'Die zweite nicht.' }, 409)
    list()

    const user = userEvent.setup()
    const answered = globalThis.fetch
    let release = () => {}
    const held = new Promise<void>((resolve) => {
      release = resolve
    })

    vi.stubGlobal('fetch', async (path: string, init?: RequestInit) => {
      if (path === '/deadlines/d-1/done') {
        await held
      }

      return answered(path, init)
    })

    const table = await screen.findByRole('table')
    const [first, second] = await within(table).findAllByRole('button', { name: 'Erledigt' })

    await user.click(first as HTMLElement)
    server.answer('GET', firstPage, aPage([]))
    await user.click(second as HTMLElement)
    expect(await screen.findByText(/Die zweite nicht\./)).toBeTruthy()
    release()
    expect(await screen.findByText(/Die erste nicht\./)).toBeTruthy()
    expect(screen.getByText(/Die zweite nicht\./)).toBeTruthy()
  })

  it('is done with a refusal once the same one is tried again and comes through (opengewerk#1522)', async () => {
    server.answer('GET', firstPage, aPage([aDeadline({})]))
    server.answer('POST', '/deadlines/d-1/done', { message: 'Die erste nicht.' }, 409)
    list()

    const user = userEvent.setup()
    const ending = async () => {
      const table = await screen.findByRole('table')

      await user.click(await within(table).findByRole('button', { name: 'Erledigt' }))
    }

    await ending()
    expect(await screen.findByText(/Die erste nicht\./)).toBeTruthy()
    server.answer('POST', '/deadlines/d-1/done', {})
    server.answer('GET', firstPage, aPage([]))
    await ending()
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: 'Frist zu Paket P-0042 ändern' })).toBeNull()
    })
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)))
    expect(screen.queryByText(/Die erste nicht\./)).toBeNull()
  })

  it('is done with a save that got lost once the same card is tried again (opengewerk#1522)', async () => {
    server.answer('GET', firstPage, aPage([aDeadline({ ownLeadDays: 2 })]))
    server.answer('PATCH', '/deadlines/d-1', { message: 'Das Speichern nicht.' }, 503)
    server.answer('POST', '/deadlines/d-1/done', { message: 'Die Frist ist jetzt später.' }, 409)
    list()

    const user = userEvent.setup()

    await user.click(await screen.findByRole('button', { name: 'Frist zu Paket P-0042 ändern' }))
    await user.type(screen.getByLabelText('Vorlauf in Tagen'), '7')
    await user.click(screen.getByRole('button', { name: 'Speichern' }))
    expect(await screen.findByText(/Das Speichern nicht\./)).toBeTruthy()
    server.answer('GET', firstPage, aPage([]))
    await user.click(screen.getByRole('button', { name: 'Als erledigt markieren' }))
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: 'Als erledigt markieren' })).toBeNull()
    })
    expect(await screen.findByText(/Die Frist ist jetzt später\./)).toBeTruthy()
    expect(screen.queryByText(/Das Speichern nicht\./)).toBeNull()
  })

  it.each([
    ['saved on its card', 'PATCH', 'Speichern'],
    ['ended on its card', 'POST', 'Als erledigt markieren'],
    ['ended in its line', 'POST', 'Erledigt'],
  ])(
    'sends nothing else of a deadline while it is being %s, also with its card opened anew (opengewerk#1522)',
    async (_, method, press) => {
      const other = aDeadline({ id: 'd-2', parcelNumber: 'P-0043', source: { label: 'P-0043' } })

      server.answer('GET', firstPage, aPage([aDeadline({ ownLeadDays: 2 }), other]))
      server.answer('PATCH', '/deadlines/d-1', { message: 'Gerade nicht.' }, 503)
      server.answer('POST', '/deadlines/d-1/done', { message: 'Gerade nicht.' }, 503)
      list()

      const user = userEvent.setup()
      const answered = globalThis.fetch
      let release = () => {}
      const held = new Promise<void>((resolve) => {
        release = resolve
      })

      vi.stubGlobal('fetch', async (path: string, init?: RequestInit) => {
        if (init?.method === method) {
          await held
        }

        return answered(path, init)
      })

      const locked = (button: HTMLElement) =>
        button.hasAttribute('disabled') || button.getAttribute('aria-disabled') === 'true'
      const inLine = (at: number) =>
        within(screen.getByRole('table')).getAllByRole('button', { name: 'Erledigt' })[at]!
      const onCard = (name: string) => screen.getByRole('button', { name })
      const open = async () => {
        await user.click(
          await screen.findByRole('button', { name: 'Frist zu Paket P-0042 ändern' }),
        )
        await user.type(screen.getByLabelText('Vorlauf in Tagen'), '7')
      }
      const all = () => [inLine(0), onCard('Speichern'), onCard('Als erledigt markieren')]

      await open()
      expect(all().map(locked)).toEqual([false, false, false])
      await user.click(press === 'Erledigt' ? inLine(0) : onCard(press))
      await waitFor(() => {
        expect(all().map(locked)).toEqual([true, true, true])
      })
      // What goes with the card once it is answered cannot be typed any more.
      expect(screen.getByLabelText<HTMLInputElement>('Vorlauf in Tagen').disabled).toBe(
        press !== 'Erledigt',
      )
      expect(screen.getByLabelText<HTMLSelectElement>('Verantwortlich').disabled).toBe(
        press !== 'Erledigt',
      )
      // Another one is free all the while.
      expect(locked(inLine(1))).toBe(false)
      await user.click(onCard('Abbrechen'))
      expect(locked(inLine(0))).toBe(true)
      await open()
      expect(all().map(locked)).toEqual([true, true, true])
      release()
      await waitFor(() => {
        expect(all().map(locked)).toEqual([false, false, false])
      })
    },
  )

  it.each([
    ['a save without an answer', 'PATCH', '/deadlines/d-1', 503, 'Speichern'],
    ['a refused save', 'PATCH', '/deadlines/d-1', 422, 'Speichern'],
    ['an ending without an answer', 'POST', '/deadlines/d-1/done', 503, 'Als erledigt markieren'],
    ['a refused ending', 'POST', '/deadlines/d-1/done', 409, 'Als erledigt markieren'],
  ])(
    'says in the line of a deadline what came of %s once its card was left before (opengewerk#1522)',
    async (_, method, path, status, press) => {
      const mine = aDeadline({ ownLeadDays: 2 })
      const other = aDeadline({ id: 'd-2', parcelNumber: 'P-0043', source: { label: 'P-0043' } })

      server.answer('GET', firstPage, aPage([mine, other]))
      server.answer(method, path, { message: 'Gerade nicht.' }, status)
      list()

      const user = userEvent.setup()
      const answered = globalThis.fetch
      let release = () => {}
      const held = new Promise<void>((resolve) => {
        release = resolve
      })

      vi.stubGlobal('fetch', async (asked: string, init?: RequestInit) => {
        if (init?.method === method) {
          await held
        }

        return answered(asked, init)
      })
      await user.click(await screen.findByRole('button', { name: 'Frist zu Paket P-0042 ändern' }))
      await user.type(screen.getByLabelText('Vorlauf in Tagen'), '7')
      await user.click(screen.getByRole('button', { name: press }))
      await user.click(screen.getByRole('button', { name: 'Frist zu P-0043 ändern' }))
      release()

      const said = await screen.findByText('Gerade nicht.')

      expect(screen.getByRole('table').contains(said)).toBe(true)
      expect(screen.getAllByText(/Gerade nicht/)).toHaveLength(1)

      // Its card says it instead while it is open, and with that it is read.
      await user.click(screen.getByRole('button', { name: 'Frist zu Paket P-0042 ändern' }))
      expect(screen.getByRole('table').contains(screen.getByText(/Gerade nicht/))).toBe(false)
      await user.click(screen.getByRole('button', { name: 'Abbrechen' }))
      expect(screen.queryByText(/Gerade nicht/)).toBeNull()
    },
  )

  it('says at once that an ending did not go out without a connection, and frees the deadline (opengewerk#1522)', async () => {
    server.answer('GET', firstPage, aPage([aDeadline()]))
    server.answer('POST', '/deadlines/d-1/done', { message: 'Gerade nicht.' }, 503)
    list()

    const user = userEvent.setup()
    const end = within(await screen.findByRole('table')).getByRole('button', { name: 'Erledigt' })

    onlineManager.setOnline(false)

    try {
      await user.click(end)
      expect(await screen.findByText('Gerade nicht.')).toBeTruthy()
      await waitFor(() => {
        expect(end.getAttribute('aria-disabled')).not.toBe('true')
        expect(end.hasAttribute('disabled')).toBe(false)
      })
    } finally {
      onlineManager.setOnline(true)
    }
  })

  it('is done with a save that got lost once it comes through from the card, with its line still there (opengewerk#1522)', async () => {
    server.answer('GET', firstPage, aPage([aDeadline({ ownLeadDays: 2 })]))
    server.answer('PATCH', '/deadlines/d-1', { message: 'Gerade nicht.' }, 503)
    list()

    const user = userEvent.setup()

    await user.click(await screen.findByRole('button', { name: 'Frist zu Paket P-0042 ändern' }))
    await user.type(screen.getByLabelText('Vorlauf in Tagen'), '7')
    await user.click(screen.getByRole('button', { name: 'Speichern' }))
    await screen.findByText('Gerade nicht.')
    server.answer('PATCH', '/deadlines/d-1', {})
    await user.click(screen.getByRole('button', { name: 'Speichern' }))
    await waitFor(() => {
      expect(screen.queryByLabelText('Vorlauf in Tagen')).toBeNull()
    })
    expect(screen.getByRole('button', { name: 'Frist zu Paket P-0042 ändern' })).toBeTruthy()
    expect(screen.queryByText(/Gerade nicht/)).toBeNull()
  })

  it('leaves a card opened since alone where the answer to an own ending comes late (opengewerk#1522)', async () => {
    let ends: { onDone: () => void; onClose: () => void } | undefined

    server.answer('GET', firstPage, aPage([aDeadline({ ownLeadDays: 2 })]))
    server.answer('PATCH', '/deadlines/d-1', { message: 'Gerade nicht.' }, 503)
    list(undefined, {
      applies: () => true,
      label: 'Unterschrift',
      dialog: (_deadline, on) => {
        ends = on

        return null
      },
    })

    const user = userEvent.setup()

    await user.click(await screen.findByRole('button', { name: 'Unterschrift' }))

    const signed = ends!

    act(() => {
      signed.onClose()
    })
    await user.click(screen.getByRole('button', { name: 'Frist zu Paket P-0042 ändern' }))
    await user.type(screen.getByLabelText('Vorlauf in Tagen'), '7')
    await user.click(screen.getByRole('button', { name: 'Speichern' }))
    await screen.findByText('Gerade nicht.')

    const before = asked(firstPage)

    act(() => {
      signed.onDone()
    })
    await waitFor(() => {
      expect(asked(firstPage)).toBeGreaterThan(before)
    })
    expect(screen.getByText('Gerade nicht.')).toBeTruthy()
    expect(screen.getByLabelText<HTMLInputElement>('Vorlauf in Tagen').value).toBe('27')
  })

  it('ends a deadline once, also where it is pressed again before the list is read anew (opengewerk#1522)', async () => {
    server.answer('GET', firstPage, aPage([aDeadline()]))
    server.answer('POST', '/deadlines/d-1/done', {})
    list()

    const user = userEvent.setup()
    const end = within(await screen.findByRole('table')).getByRole('button', { name: 'Erledigt' })
    const answered = globalThis.fetch
    let release = () => {}
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    const before = server.heard.length

    vi.stubGlobal('fetch', async (path: string, init?: RequestInit) => {
      if (path === firstPage) {
        await held
      }

      return answered(path, init)
    })
    await user.click(end)
    await waitFor(() => {
      expect(afterChange).toHaveBeenCalledOnce()
    })
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)))
    await user.click(end)
    release()
    await waitFor(() => {
      expect(end.getAttribute('aria-disabled')).not.toBe('true')
    })
    expect(server.heard.slice(before).filter((call) => call.method === 'POST')).toHaveLength(1)
  })

  it('frees a deadline once the list is read, whatever else is still on its way (opengewerk#1522)', async () => {
    const other = aDeadline({ id: 'd-2', parcelNumber: 'P-0043', source: { label: 'P-0043' } })

    server.answer('GET', firstPage, aPage([aDeadline(), other]))
    server.answer('POST', '/deadlines/d-1/done', {})
    list()

    const user = userEvent.setup()
    const table = await screen.findByRole('table')
    const end = within(table).getAllByRole('button', { name: 'Erledigt' })[0]!
    const answered = globalThis.fetch
    const waiting: string[] = []

    vi.stubGlobal('fetch', async (path: string, init?: RequestInit) => {
      if (init?.method !== 'POST' && path !== firstPage) {
        waiting.push(path)
        await new Promise(() => {})
      }

      return answered(path, init)
    })

    const before = asked(firstPage)

    await user.click(end)
    await waitFor(() => {
      expect(asked(firstPage)).toBeGreaterThan(before)
      expect(end.getAttribute('aria-disabled')).not.toBe('true')
      expect(end.hasAttribute('disabled')).toBe(false)
    })
    // The kinds and the pass of the engine are asked for anew as well.
    expect(waiting.length).toBeGreaterThan(0)
  })

  it('keeps what an open card says while somebody searches (opengewerk#1522)', async () => {
    server.answer('GET', firstPage, aPage([aDeadline({ ownLeadDays: 2 })]))
    server.answer('GET', '/deadlines?status=open&search=P&limit=50', aPage([aDeadline()]))
    server.answer('PATCH', '/deadlines/d-1', { message: 'Gerade nicht.' }, 503)
    list()

    const user = userEvent.setup()

    await user.click(await screen.findByRole('button', { name: 'Frist zu Paket P-0042 ändern' }))
    await user.type(screen.getByLabelText('Vorlauf in Tagen'), '7')
    await user.click(screen.getByRole('button', { name: 'Speichern' }))
    await screen.findByText('Gerade nicht.')
    await user.type(screen.getByLabelText('Fristen durchsuchen'), 'P')
    expect(screen.getByLabelText<HTMLInputElement>('Vorlauf in Tagen').value).toBe('27')
    expect(screen.getByText('Gerade nicht.')).toBeTruthy()
  })

  it('keeps what was typed on a card where the filter in force is pressed once more (opengewerk#1522)', async () => {
    server.answer('GET', firstPage, aPage([aDeadline({ ownLeadDays: 2 })]))
    list()

    const user = userEvent.setup()

    await user.click(await screen.findByRole('button', { name: 'Frist zu Paket P-0042 ändern' }))
    await user.type(screen.getByLabelText('Vorlauf in Tagen'), '7')
    await user.click(screen.getByRole('button', { name: 'Offen' }))
    expect(screen.getByLabelText<HTMLInputElement>('Vorlauf in Tagen').value).toBe('27')
  })

  it('says above the list why a deadline was refused that was dropped meanwhile (opengewerk#1522)', async () => {
    const all = '/deadlines?status=all&limit=50'

    server.answer('GET', firstPage, aPage([aDeadline()]))
    server.answer('GET', all, aPage([aDeadline()]))
    server.answer('POST', '/deadlines/d-1/done', { message: 'Die Frist gibt es nicht mehr.' }, 409)
    list()

    const user = userEvent.setup()

    await user.click(await screen.findByRole('button', { name: 'Alle' }))
    server.answer('GET', all, aPage([aDeadline({ status: 'dropped' })]))
    await user.click(
      within(await screen.findByRole('table')).getByRole('button', { name: 'Erledigt' }),
    )
    expect(
      await screen.findByText('Abholung eines Pakets, Paket P-0042: Die Frist gibt es nicht mehr.'),
    ).toBeTruthy()
  })

  it.each([
    ['the save of a card closed before got lost too', 'PATCH', '/deadlines/d-1', 503, 'Speichern'],
    ['ending one before is refused', 'POST', '/deadlines/d-1/done', 409, 'Als erledigt markieren'],
  ])(
    'still says that a save got lost once %s (opengewerk#1522)',
    async (_, method, path, status, button) => {
      const first = aDeadline({ ownLeadDays: 2 })

      server.answer(
        'GET',
        firstPage,
        aPage([
          first,
          aDeadline({ id: 'd-2', parcelNumber: 'P-0043', source: { label: 'P-0043' } }),
        ]),
      )
      server.answer(method, path, { message: 'Die erste nicht.' }, status)
      server.answer('PATCH', '/deadlines/d-2', { message: 'Die zweite nicht.' }, 503)
      list()

      const user = userEvent.setup()
      const answered = globalThis.fetch
      let release = () => {}
      const held = new Promise<void>((resolve) => {
        release = resolve
      })
      let came = false

      vi.stubGlobal('fetch', async (asked: string, init?: RequestInit) => {
        const late = init?.method === method && asked.endsWith(path)

        if (late) {
          await held
        }

        const answer = await answered(asked, init)

        came ||= late

        return answer
      })
      await user.click(await screen.findByRole('button', { name: 'Frist zu Paket P-0042 ändern' }))
      await user.type(screen.getByLabelText('Vorlauf in Tagen'), '7')
      await user.click(screen.getByRole('button', { name: button }))
      await user.click(screen.getByRole('button', { name: 'Abbrechen' }))
      await user.click(screen.getByRole('button', { name: 'Frist zu P-0043 ändern' }))
      await user.type(screen.getByLabelText('Vorlauf in Tagen'), '9')
      // With its save the second one leaves the list, and its card with it.
      server.answer('GET', firstPage, aPage([first]))
      await user.click(screen.getByRole('button', { name: 'Speichern' }))
      await waitFor(() => {
        expect(screen.queryByRole('button', { name: 'Frist zu P-0043 ändern' })).toBeNull()
      })
      expect(screen.getByText(/Die zweite nicht\./)).toBeTruthy()

      release()
      await waitFor(() => {
        expect(came).toBe(true)
      })
      await act(() => new Promise((resolve) => setTimeout(resolve, 20)))
      expect(screen.getByText(/Die zweite nicht\./)).toBeTruthy()

      // Nor does a try at the other one take it away.
      await user.click(within(screen.getByRole('table')).getByRole('button', { name: 'Erledigt' }))
      expect(await screen.findByText(/Die zweite nicht\./)).toBeTruthy()
    },
  )

  it('offers no lead on the card of a kind that waits for its day (opengewerk#1335)', async () => {
    server.answer('GET', '/deadlines/kinds', [{ ...pickup, waitsForTheDay: true }, doors])
    server.answer('GET', firstPage, aPage([aDeadline({ ownLeadDays: 4 })]))
    server.answer('PATCH', '/deadlines/d-1', aDeadline())
    list()

    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'Frist zu Paket P-0042 ändern' }))
    expect(screen.queryByLabelText('Vorlauf in Tagen')).toBeNull()
    // The one set before stays as it is.
    await user.selectOptions(screen.getByLabelText('Verantwortlich'), 'u-1')
    await user.click(screen.getByRole('button', { name: 'Speichern' }))
    await waitFor(() => {
      expect(server.heard.find((call) => call.method === 'PATCH')?.body).toEqual({
        responsibleUserId: 'u-1',
      })
    })
  })

  it('lets the application follow up once the card of a deadline is saved', async () => {
    server.answer('GET', firstPage, aPage([aDeadline()]))
    server.answer('PATCH', '/deadlines/d-1', aDeadline({ ownLeadDays: 3 }))
    list()

    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'Frist zu Paket P-0042 ändern' }))

    // Nothing changed yet, so there is nothing to save.
    expect((screen.getByRole('button', { name: 'Speichern' }) as HTMLButtonElement).disabled).toBe(
      true,
    )

    await user.type(screen.getByLabelText('Vorlauf in Tagen'), '3')
    await user.click(screen.getByRole('button', { name: 'Speichern' }))

    await waitFor(() => {
      expect(afterChange).toHaveBeenCalledTimes(1)
    })
    // Only the lead, which is what changed: the person stays whoever somebody
    // else may have chosen since the card was opened (opengewerk-haustechnik#31).
    expect(server.heard.find((call) => call.method === 'PATCH')?.body).toEqual({ leadDays: 3 })
  })

  it('shows a box per deadline on a phone, with what the application adds and its buttons', async () => {
    onAPhone()
    server.answer('GET', firstPage, aPage([aDeadline()]))
    list()

    const boxes = await screen.findByRole('list', { name: 'Fristen' })

    expect(screen.queryByRole('table', { name: 'Fristen' })).toBeNull()
    expect(within(boxes).getByText('Abholung eines Pakets · P-0042 · Max Mitglied')).toBeTruthy()
    expect(within(boxes).getByRole('link', { name: 'Paket P-0042' })).toBeTruthy()
    await waitFor(() => {
      expect(within(boxes).getByRole('button', { name: 'Erledigt' })).toBeTruthy()
    })
  })

  it('offers nothing to press on a phone without the right to decide', async () => {
    onAPhone()
    rightsOf('deadlines.read')
    server.answer('GET', firstPage, aPage([aDeadline()]))
    list()

    // As in the table: the list is only asked for once the rights are known.
    const boxes = await screen.findByRole('list', { name: 'Fristen' })

    expect(within(boxes).getByText('Abholung eines Pakets · P-0042 · Max Mitglied')).toBeTruthy()
    expect(within(boxes).queryByRole('button', { name: 'Erledigt' })).toBeNull()
    expect(within(boxes).queryByRole('button', { name: /ändern$/ })).toBeNull()
  })

  it('says what the application says when nothing is open', async () => {
    list()

    expect(await screen.findByText('Gerade wartet kein Paket.')).toBeTruthy()
  })
})

describe('the settings of the deadlines', () => {
  it('take an interval in months for a kind that counts in months, and send it in that unit', async () => {
    server.answer('PUT', '/settings/deadlines/door.check', {
      ...doors,
      setting: { ...doors.setting, intervalMonths: 3 },
    })
    settings()

    const interval = await screen.findByLabelText('Prüfung alle')
    expect((interval as HTMLInputElement).value).toBe('6')
    expect(screen.getAllByText('Monate').length).toBeGreaterThan(0)

    const user = userEvent.setup()
    await user.clear(interval)
    await user.type(interval, '3')
    const card = interval.closest('section') ?? document.body
    await user.click(within(card as HTMLElement).getByRole('button', { name: 'Speichern' }))

    await waitFor(() => {
      expect(
        server.heard.find(
          (call) => call.method === 'PUT' && call.path === '/settings/deadlines/door.check',
        )?.body,
      ).toEqual({ leadDays: null, intervalMonths: 3, responsibleUserId: null, reminder: null })
    })
  })

  it('offer no lead for a kind that waits for its day (opengewerk#1335)', async () => {
    server.answer('GET', '/settings/deadlines', [pickup, { ...doors, waitsForTheDay: true }])
    settings()

    const card = (await screen.findByLabelText('Prüfung alle')).closest('section')

    expect(within(card as HTMLElement).queryByLabelText('Vorlauf')).toBeNull()
    expect(screen.getAllByLabelText('Vorlauf')).toHaveLength(1)
  })

  it('refuses an interval in months out of bounds before anything is sent', async () => {
    settings()

    const interval = await screen.findByLabelText('Prüfung alle')
    const user = userEvent.setup()
    await user.clear(interval)
    await user.type(interval, '601')

    expect(screen.getByText('Die Frist ist höchstens 600 Monate lang.')).toBeTruthy()
  })

  it('sends an interval in days for a kind that counts in days', async () => {
    server.answer('PUT', '/settings/deadlines/parcel.pickup', pickup)
    settings()

    const interval = await screen.findByLabelText('Abholung binnen')
    const user = userEvent.setup()
    await user.clear(interval)
    await user.type(interval, '10')
    const card = interval.closest('section') ?? document.body
    await user.click(within(card as HTMLElement).getByRole('button', { name: 'Speichern' }))

    await waitFor(() => {
      expect(
        server.heard.find(
          (call) => call.method === 'PUT' && call.path === '/settings/deadlines/parcel.pickup',
        )?.body,
      ).toEqual({ leadDays: null, intervalDays: 10, responsibleUserId: null, reminder: null })
    })
  })

  it('ask how a kind that reminds does so, and send the way of the kind as its own (opengewerk-haustechnik#269)', async () => {
    server.answer('PUT', '/settings/deadlines/parcel.pickup', {
      ...pickup,
      setting: { ...pickup.setting, reminder: 'email' },
    })
    settings()

    const reminder = (await screen.findByLabelText('Erinnerung')) as HTMLSelectElement
    // Its own way first, and no "push alone": push reaches only who switched it on.
    expect(reminder.value).toBe('email_and_push')
    expect([...reminder.options].map((option) => option.textContent)).toEqual([
      'E-Mail und Push',
      'Nur E-Mail',
      'Keine Nachricht',
    ])
    expect(
      screen.getByText('Push nur für Personen, die es für sich eingeschaltet haben.'),
    ).toBeTruthy()
    // The kind that does not remind is asked nothing of the sort.
    expect(screen.getAllByLabelText('Erinnerung')).toHaveLength(1)

    const user = userEvent.setup()
    await user.selectOptions(reminder, 'email')
    const card = reminder.closest('section') ?? document.body
    await user.click(within(card as HTMLElement).getByRole('button', { name: 'Speichern' }))

    await waitFor(() => {
      expect(
        server.heard.find(
          (call) => call.method === 'PUT' && call.path === '/settings/deadlines/parcel.pickup',
        )?.body,
      ).toEqual({ leadDays: null, intervalDays: null, responsibleUserId: null, reminder: 'email' })
    })
  })

  it('shows what the application puts beside a kind, and its remark', async () => {
    settings()

    expect(await screen.findByText('Haus')).toBeTruthy()
    expect(
      screen.getByText('Eine einzelne Frist bekommt in der Liste einen eigenen Vorlauf.'),
    ).toBeTruthy()
    expect(screen.getByText('Bei Fälligkeit: note.')).toBeTruthy()
  })

  it('are only read without the right to change them', async () => {
    rightsOf('deadlines.read')
    settings()

    await screen.findByText('Prüfung der Brandschutztüren')
    await waitFor(() => {
      expect((screen.getByLabelText('Prüfung alle') as HTMLInputElement).disabled).toBe(true)
    })
    expect(screen.queryByRole('button', { name: 'Speichern' })).toBeNull()
  })
})
