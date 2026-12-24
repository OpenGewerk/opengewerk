import { Link } from '@tanstack/react-router'

import { useBooksOnly } from '../app/queries.js'

/** The name of a customer, leading to them for whoever has the customers; the tax adviser (#326) has not. */
export function CustomerLink({ id, name }: { readonly id: string; readonly name: string }) {
  return useBooksOnly() ? (
    name
  ) : (
    <Link to={`/kunden/${id}`} className="text-ink no-underline">
      {name}
    </Link>
  )
}
