import { describe, expect, it } from 'vitest'

import { officeRouter } from '../office/router.js'
import { siteRouter } from '../site/router.js'

describe('a screen', () => {
  it.each([
    ['office', officeRouter],
    ['site', siteRouter],
  ] as const)('is put up anew for another record in the %s (#1530)', (_, router) => {
    const key = (supplierId: string) =>
      JSON.stringify(
        router.options.defaultRemountDeps?.({
          routeId: '__root__',
          params: { supplierId },
        } as never),
      )

    expect(key('s-1')).not.toBe(key('s-2'))
    expect(key('s-1')).toBe(key('s-1'))
  })

  it.each([
    '/verteiler/$boardId',
    '/stromkreise/$circuitId',
    '/wechselrichter/$inverterId',
    '/strings/$stringId',
  ] as const)('stays at %s, with the focus in the tree (#1530)', (path) => {
    const key = (id: string) =>
      JSON.stringify(
        officeRouter.routesByPath[path].options.remountDeps?.({
          params: { boardId: id, circuitId: id, inverterId: id, stringId: id },
        } as never),
      )

    expect(key('1')).toBe('{}')
    expect(key('2')).toBe('{}')
  })

  it('stays where the days of the times are leafed through, with the focus on the arrow (#1530)', () => {
    const key = (day: string) =>
      JSON.stringify(
        siteRouter.routesByPath['/zeiten/$day'].options.remountDeps?.({ params: { day } } as never),
      )

    expect(key('2026-12-01')).toBe('{}')
    expect(key('2026-12-02')).toBe('{}')
  })
})
