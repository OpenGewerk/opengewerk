import { Link } from '@tanstack/react-router'
import type { ReactNode } from 'react'

import { useBooksOnly } from '../app/queries.js'

/** What names a job, leading to it for whoever has the jobs; the tax adviser (#326) has not. */
export function JobLink({
  id,
  className,
  children,
}: {
  readonly id: string
  readonly className?: string
  readonly children: ReactNode
}) {
  return useBooksOnly() ? (
    children
  ) : (
    <Link to="/auftraege/$jobId" params={{ jobId: id }} className={className}>
      {children}
    </Link>
  )
}
