import type { IsoDate } from '@opengewerk/domain'
import type { SiteStateDuty } from '@opengewerk/domain/state-duty'
import { request } from '@opengewerk/platform-web/sync'

/**
 * The inspections of a state's ordinance taken over at a site (#1293), as
 * the server keeps them. Read and written straight at the route, like the
 * grid operators: the office keeps them at a desk, and no device carries them.
 */
export interface SiteStateDutyEntry extends SiteStateDuty {
  readonly dueOn: IsoDate
  /** The installation it hangs on, by its designation. */
  readonly installation: string | null
}

export interface TakeOver {
  readonly ruleKey: string
  readonly systemKind: string
  /** The state, the version and the kind of building the dialog showed it for. */
  readonly state: string
  readonly ruleValidFrom: string
  readonly buildingKind: string
  /** What the dialog said the ordinance adds about the installation, null for nothing. */
  readonly systemNote: string | null
  readonly installationId: string | null
  readonly lastInspectedOn: IsoDate | null
  /** Only where the ordinance names no interval. */
  readonly intervalMonths: number | null
  /** For a further installation of a kind the site has this duty for already (#1304). */
  readonly further?: true
}

export type DutyChange = Partial<
  Pick<TakeOver, 'installationId' | 'lastInspectedOn' | 'intervalMonths'>
>

function path(siteId: string, id?: string): string {
  const base = `/sites/${encodeURIComponent(siteId)}/state-duties`

  return id === undefined ? base : `${base}/${encodeURIComponent(id)}`
}

export function stateDuties(siteId: string): Promise<readonly SiteStateDutyEntry[]> {
  return request<readonly SiteStateDutyEntry[]>(path(siteId))
}

export function takeOverDuty(siteId: string, values: TakeOver): Promise<SiteStateDutyEntry> {
  return request<SiteStateDutyEntry>(path(siteId), {
    method: 'POST',
    body: JSON.stringify(values),
  })
}

export function changeDuty(
  siteId: string,
  id: string,
  values: DutyChange,
): Promise<SiteStateDutyEntry> {
  return request<SiteStateDutyEntry>(path(siteId, id), {
    method: 'PATCH',
    body: JSON.stringify(values),
  })
}

/**
 * An inspection made (#1307): its day becomes the last one, and the deadline
 * moves to the next. `dueOn` is the day that was due, as the dialog showed it.
 */
export function recordInspection(
  siteId: string,
  id: string,
  values: { readonly inspectedOn: IsoDate; readonly dueOn: IsoDate },
): Promise<SiteStateDutyEntry> {
  return request<SiteStateDutyEntry>(`${path(siteId, id)}/inspections`, {
    method: 'POST',
    body: JSON.stringify(values),
  })
}

export function removeDuty(siteId: string, id: string): Promise<unknown> {
  return request(path(siteId, id), { method: 'DELETE' })
}
