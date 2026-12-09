import type { JobStatus, RecordState } from '@opengewerk/domain'
import { Status, statusIcons } from '@opengewerk/platform-web'
import type { StatusTone } from '@opengewerk/platform-web'

import { jobStatusLabel, jobStatusOf } from '../../app/labels.js'

/**
 * The state of a job as the canvas marks it (#219). On its own, so that the
 * list of customers, the first page of the office, shows it without the
 * screens of jobs and documents (#1165, the budget of the office): a running job plays, a
 * draft is a draft, a finished one is ticked and a cancelled one barred.
 */
const jobStates: Readonly<
  Record<JobStatus, { readonly tone: StatusTone; readonly icon?: typeof statusIcons.play }>
> = {
  draft: { tone: 'draft' },
  active: { tone: 'waiting', icon: statusIcons.play },
  completed: { tone: 'done' },
  cancelled: { tone: 'neutral', icon: statusIcons.ban },
}

export function JobState({ job }: { readonly job: RecordState }) {
  const status = jobStatusOf(job)
  const { tone, icon } = jobStates[status]

  return (
    <Status tone={tone} icon={icon}>
      {jobStatusLabel[status]}
    </Status>
  )
}
