import { useQuery } from '@tanstack/react-query'

import { inquiries, inquiriesKey } from '../session/books.js'

/** How many questions wait for an answer of the business, for the navigation. */
export function useOpenInquiries(may: boolean): number {
  const open = useQuery({
    queryKey: [...inquiriesKey, 'open'],
    queryFn: () => inquiries('open'),
    enabled: may,
    staleTime: 60_000,
  })

  return (open.data ?? []).filter((inquiry) => inquiry.state === 'open' && !inquiry.mine).length
}
