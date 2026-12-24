import { Link } from '@tanstack/react-router'
import type { ReactNode } from 'react'

import { useMay } from '../app/queries.js'

/** Where a setting stands, leading there for whoever may see the settings, and said to everybody else (#326). */
export function SettingsLink({
  to,
  className,
  children,
}: {
  readonly to: string
  readonly className?: string
  readonly children: ReactNode
}) {
  return useMay('settings.read') ? (
    <Link to={to} className={className}>
      {children}
    </Link>
  ) : (
    children
  )
}
