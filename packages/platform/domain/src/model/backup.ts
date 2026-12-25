/**
 * What the office is told about the backups of its instance (#130), by the
 * server, which alone can read the record a backup leaves behind. Here and
 * not in the server because the screen reads the same shape.
 *
 * `unknown` when the instance does not know where that record is, which is a
 * development machine or the preview, and nothing to warn about. `none` when
 * it knows and there is no record yet. `recorded` with the last backup that
 * finished.
 */
export type BackupStatus =
  | { readonly state: 'unknown' }
  | { readonly state: 'none'; readonly overdue: boolean; readonly time: string }
  | {
      readonly state: 'recorded'
      /** When it finished, as an ISO timestamp in UTC. */
      readonly finishedAt: string
      readonly archive: string
      readonly bytes: number
      readonly encrypted: boolean
      /**
       * Whether the key it is encrypted to is made to hold against a quantum
       * computer as well (#1404). `null` for an archive in the clear and for
       * a record from before backups said so.
       */
      readonly postQuantum: boolean | null
      readonly overdue: boolean
      /** When the nightly backup runs, "HH:MM", as the operators of the instance set it (#188). */
      readonly time: string
    }

/**
 * What a backup is encrypted to (#1404): a key made to hold against a quantum
 * computer as well, one from before those, or none.
 */
export type BackupKey = 'postQuantum' | 'older' | 'none'

/**
 * What the area of the instance is told about its backups, for whoever runs it
 * and can give them another key: what the last one is encrypted to, or null
 * where there is none yet or its record does not say.
 */
export interface InstanceBackupState {
  readonly key: BackupKey | null
}

/** When the nightly backup runs until an operator chooses another time. */
export const defaultBackupTime = '02:30'

/**
 * After this long without a backup the office warns. Two nights: one missed
 * night is a machine that was off, two are something to look at.
 */
export const backupOverdueAfterHours = 48
