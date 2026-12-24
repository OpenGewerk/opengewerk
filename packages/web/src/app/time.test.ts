import 'fake-indexeddb/auto'

import { germanYear, type IsoDate, type RecordState } from '@opengewerk/domain'
import { openLocalStore } from '@opengewerk/platform-web/sync'
import { TestServer } from '@opengewerk/platform-web/testing'
import { describe, expect, it } from 'vitest'

import { SyncClient } from '../sync/client.js'
import {
  entriesOf,
  instantOf,
  minutesAtJob,
  minutesOf,
  parseStopwatch,
  recordEntry,
  startStopwatch,
  stopStopwatch,
} from './time.js'

describe('a clock time typed on site', () => {
  it('is read as the time on a wall in Germany, summer and winter', () => {
    expect(instantOf('2026-01-15', '08:00')).toBe('2026-01-15T07:00:00.000Z')
    expect(instantOf('2026-07-15', '08:00')).toBe('2026-07-15T06:00:00.000Z')
  })

  it('holds on the two nights the clocks change', () => {
    // Summer time begins at two in the morning, which becomes three.
    expect(instantOf('2026-03-29', '03:30')).toBe('2026-03-29T01:30:00.000Z')
    expect(instantOf('2026-03-29', '01:30')).toBe('2026-03-29T00:30:00.000Z')
    // And ends at three, which becomes two again; the earlier half-past-two
    // is still summer time.
    expect(instantOf('2026-10-25', '01:30')).toBe('2026-10-24T23:30:00.000Z')
    expect(instantOf('2026-10-25', '04:00')).toBe('2026-10-25T03:00:00.000Z')
  })

  it('is nothing when the day or the clock is not one', () => {
    expect(instantOf('', '08:00')).toBeNull()
    expect(instantOf('2026-01-15', '8')).toBeNull()
  })
})

describe('the sum of a day', () => {
  it('has time once that two entries have, as the note on the day says (#1379)', () => {
    const entry = (kind: string, from: string, until: string): RecordState => ({
      kind,
      startedAt: `2026-11-02T${from}:00.000Z`,
      endedAt: `2026-11-02T${until}:00.000Z`,
    })
    const day = [
      entry('work', '07:00', '11:00'),
      entry('travel', '09:00', '11:30'),
      entry('break', '10:00', '10:20'),
    ]

    expect(minutesOf(day)).toBe(270)
    expect(minutesOf(day, 'work')).toBe(120)
    expect(minutesOf(day, 'travel')).toBe(150)
    expect(minutesOf(day, 'break')).toBe(20)
  })

  it('has what overlaps at midnight on one of its days, as the time account does', () => {
    const entry = (kind: string, startedAt: string, endedAt: string): RecordState => ({
      kind,
      startedAt: `${startedAt}:00.000Z`,
      endedAt: `${endedAt}:00.000Z`,
    })
    const night = [
      entry('work', '2026-11-02T18:00', '2026-11-03T04:00'),
      entry('break', '2026-11-02T20:00', '2026-11-02T20:30'),
      // From three in the morning in Germany.
      entry('work', '2026-11-03T02:00', '2026-11-03T06:00'),
      entry('travel', '2026-11-05T07:00', '2026-11-05T08:00'),
    ]
    const of = (on: string, kind?: 'work' | 'travel' | 'break') =>
      minutesOf(night, kind, on as IsoDate)

    expect([of('2026-11-02'), of('2026-11-03'), of('2026-11-05')]).toEqual([480, 240, 60])
    expect([of('2026-11-02', 'break'), of('2026-11-03', 'break')]).toEqual([30, 0])
    expect(of('2026-11-05', 'work')).toBe(0)
  })
})

describe('the time at a job', () => {
  it('is at one of two jobs where they overlap, for each person by themselves (#1379)', () => {
    const entry = (
      userId: string,
      jobId: string | null,
      from: string,
      until: string,
      more: Partial<RecordState> = {},
    ): RecordState => ({
      id: `${userId}-${from}`,
      userId,
      jobId,
      kind: 'work',
      startedAt: `2026-11-02T${from}:00.000Z`,
      endedAt: `2026-11-02T${until}:00.000Z`,
      ...more,
    })
    const entries = [
      entry('jonas', 'a', '07:00', '15:00'),
      entry('jonas', 'b', '09:00', '11:00'),
      entry('jonas', 'a', '15:00', '15:30', { kind: 'travel' }),
      // Somebody else at the same time takes nothing away.
      entry('max', 'a', '09:00', '10:00'),
      // Nor does what counts no more, or a break.
      entry('max', 'b', '09:15', '09:45', { withdrawn: true }),
      entry('max', null, '09:30', '09:40', { kind: 'break' }),
    ]

    expect(minutesAtJob(entries, 'a')).toEqual([
      { userId: 'jonas', work: 360, travel: 30 },
      { userId: 'max', work: 60, travel: 0 },
    ])
    expect(minutesAtJob(entries, 'b')).toEqual([{ userId: 'jonas', work: 120, travel: 0 }])
    expect(minutesAtJob(entries, 'c')).toEqual([])
  })
})

describe('a stopwatch kept on a shared device', () => {
  const stored = JSON.stringify({
    kind: 'work',
    jobId: 'j-1',
    userId: 'u-1',
    startedAt: '2026-09-21T05:00:00.000Z',
    place: null,
    resume: null,
  })

  it('belongs to the person who started it', () => {
    expect(parseStopwatch(stored, 'u-1')).toMatchObject({ kind: 'work', jobId: 'j-1' })
    expect(parseStopwatch(stored, 'u-2')).toBeNull()
    expect(parseStopwatch(stored, null)).toBeNull()
  })

  it('is nothing when it is not one this build wrote', () => {
    expect(parseStopwatch('{"kind":"nap"}', 'u-1')).toBeNull()
    expect(parseStopwatch('kaputt', 'u-1')).toBeNull()
  })
})

describe('the entries of a person', () => {
  it('are their own and the ones not sent yet, and nobody is nothing', () => {
    const entries: RecordState[] = [
      { id: 'a', userId: 'u-1' },
      { id: 'b', userId: 'u-2' },
      { id: 'c' },
    ]

    expect(entriesOf(entries, 'u-1').map((entry) => entry['id'])).toEqual(['a', 'c'])
    expect(entriesOf(entries, null)).toEqual([])
  })
})

describe('an entry typed by hand', () => {
  it('is refused before the outbox when a correction has no reason or the times run backwards', async () => {
    const client = await SyncClient.start({
      store: await openLocalStore('zeiten-von-hand'),
      transport: new TestServer(),
      writer: new TestServer(),
      deviceId: 'geraet',
      entities: ['time_entries'],
      onSignedOut: () => {},
    })
    const entry = {
      kind: 'work' as const,
      jobId: null,
      startedAt: '2026-09-21T05:00:00.000Z',
      endedAt: '2026-09-21T09:00:00.000Z',
      note: null,
    }

    expect(await recordEntry(client, entry, 'e-1')).toBe('Eine Korrektur braucht einen Grund.')
    expect(await recordEntry(client, { ...entry, endedAt: '2026-09-21T04:00:00.000Z' })).toBe(
      'Das Ende liegt nicht nach dem Beginn.',
    )
    // A year typed with two digits, which the server would refuse and so hold
    // the outbox up (GHSA-9f85-85g8-g7w3).
    expect(
      await recordEntry(client, {
        ...entry,
        startedAt: '0026-09-21T05:00:00.000Z',
        endedAt: '0026-09-21T09:00:00.000Z',
      }),
    ).toBe(
      `OpenGewerk nimmt Arbeitszeit für die Jahre 1970 bis ${String(germanYear(Date.now()) + 1)} an, nicht für 26.`,
    )
    expect(client.status().pending).toBe(0)
    expect(await recordEntry(client, entry)).toMatchObject({ outcome: 'queued' })
    expect(client.status().pending).toBe(1)

    client.stop()
  })
})

describe('a stopwatch that stops', () => {
  it('records whole minutes, so that the list and the duration agree', async () => {
    const server = new TestServer()
    const client = await SyncClient.start({
      store: await openLocalStore('zeiten-minuten'),
      transport: server,
      writer: server,
      deviceId: 'geraet',
      entities: ['time_entries'],
      onSignedOut: () => {},
    })
    const timing = { client, me: 'u-1', consent: false }

    await startStopwatch(
      { ...timing, now: new Date('2026-09-21T05:00:40.000Z') },
      { kind: 'work', jobId: null },
    )
    await stopStopwatch({ ...timing, now: new Date('2026-09-21T06:00:10.000Z') })
    await client.synchronise()

    expect(
      server
        .operations()
        .map((operation) =>
          Object.fromEntries(operation.patches.map((patch) => [patch.field, patch.to])),
        ),
    ).toEqual([
      { kind: 'work', startedAt: '2026-09-21T05:00:00.000Z', endedAt: '2026-09-21T06:00:00.000Z' },
    ])

    client.stop()
  })

  it('keeps a year before 1970 out of the outbox that a clock set back gives it (GHSA-9f85-85g8-g7w3)', async () => {
    const client = await SyncClient.start({
      store: await openLocalStore('zeiten-falsche-uhr'),
      transport: new TestServer(),
      writer: new TestServer(),
      deviceId: 'geraet',
      entities: ['time_entries'],
      onSignedOut: () => {},
    })
    const timing = { client, me: 'u-1', consent: false }

    await startStopwatch(
      { ...timing, now: new Date('1969-06-02T05:00:00.000Z') },
      { kind: 'work', jobId: null },
    )

    expect(await stopStopwatch({ ...timing, now: new Date('1969-06-02T06:00:00.000Z') })).toBe(
      'OpenGewerk nimmt Arbeitszeit für die Jahre 1970 bis 1970 an, nicht für 1969.',
    )
    expect(client.status().pending).toBe(0)

    client.stop()
  })
})
