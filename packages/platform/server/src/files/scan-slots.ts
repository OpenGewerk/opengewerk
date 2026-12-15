/**
 * The places on the virus scanner (#340). clamd checks as many files at once
 * as it has threads (MaxThreads in docker/scanner/clamd.conf), and unpacks
 * each into a /tmp of a size shared by all of them. A file waits here for a
 * place, so that one account holds at most one and one tenant at most one of
 * them: a sender with many small archives that unpack to much keeps the
 * other tenants of the instance a place and room to unpack, whatever it sends.
 */
export const scanSlotLimits = {
  /** As many as clamd has threads. */
  instance: 2,
  tenant: 1,
  account: 1,
  /** How long a file waits for a place before it is refused for now. */
  waitMs: 30_000,
}

/** Whose file waits for a place. */
export interface ScanHolder {
  readonly tenant: string
  readonly account: string | null
}

/** What a scan that found no place in time is refused with. */
export class NoScanSlot extends Error {
  constructor() {
    super('Der Virenscanner prüft gerade andere Dateien.')
  }
}

/** The places in use, one set for the process. */
class ScanSlots {
  /** `scanSlotLimits`, smaller or shorter in a test. */
  limits = { ...scanSlotLimits }

  private used = 0
  private readonly byTenant = new Map<string, number>()
  private readonly byAccount = new Map<string, number>()
  private waiting: (() => void)[] = []

  /**
   * Runs `work` once a place is free for this holder, and frees it after,
   * or once what `holdAfter` hands back for its value has settled: a scan
   * the scanner goes on with keeps its place while the answer is already
   * out. `waitMs` shortens the wait for a place, for a file whose time is
   * partly spent already.
   *
   * @throws NoScanSlot when none was free within `waitMs`
   */
  async run<T>(
    holder: ScanHolder,
    work: () => Promise<T>,
    waitMs?: number,
    holdAfter?: (value: T) => Promise<void> | undefined,
  ): Promise<T> {
    const until = performance.now() + Math.min(this.limits.waitMs, waitMs ?? this.limits.waitMs)
    let waited = false

    while (!this.fits(holder)) {
      const left = until - performance.now()

      if (left <= 0) {
        throw new NoScanSlot()
      }

      // Woken when a place is freed, or at the end of the wait, which takes
      // it off the list again.
      await new Promise<void>((resolve) => {
        const wake = () => {
          clearTimeout(timer)
          resolve()
        }
        const timer = setTimeout(() => {
          this.waiting = this.waiting.filter((other) => other !== wake)
          resolve()
        }, left)

        this.waiting.push(wake)
      })
      waited = true
    }

    // A place freed just after the wait ended, before its timer ran, is not
    // taken: the wait is over.
    if (waited && performance.now() >= until) {
      throw new NoScanSlot()
    }

    this.take(holder, 1)

    let hold: Promise<void> | undefined

    try {
      const value = await work()

      hold = holdAfter?.(value)

      return value
    } finally {
      const free = () => {
        this.take(holder, -1)

        const woken = this.waiting

        this.waiting = []

        for (const wake of woken) {
          wake()
        }
      }

      if (hold) {
        void hold.then(free, free)
      } else {
        free()
      }
    }
  }

  /** How many wait for a place now. */
  get waitingCount(): number {
    return this.waiting.length
  }

  private fits(holder: ScanHolder): boolean {
    return (
      this.used < this.limits.instance &&
      (this.byTenant.get(holder.tenant) ?? 0) < this.limits.tenant &&
      (holder.account === null || (this.byAccount.get(holder.account) ?? 0) < this.limits.account)
    )
  }

  private take(holder: ScanHolder, count: number): void {
    this.used += count
    add(this.byTenant, holder.tenant, count)

    if (holder.account !== null) {
      add(this.byAccount, holder.account, count)
    }
  }
}

function add(counts: Map<string, number>, key: string, count: number): void {
  const now = (counts.get(key) ?? 0) + count

  if (now > 0) {
    counts.set(key, now)
  } else {
    counts.delete(key)
  }
}

export const scanSlots = new ScanSlots()
