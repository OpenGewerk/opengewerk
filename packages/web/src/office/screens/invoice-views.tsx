import { Chip } from '@opengewerk/platform-web/office'
import { useNavigate } from '@tanstack/react-router'

/**
 * The four lists under "Eingangsrechnungen" (#338): the invoices by where they
 * stand, and the files they came as (#337). Which one is shown is in the
 * address, so that the way back leads to the same list.
 */

const views = [
  { key: 'entered', label: 'Zu prüfen', to: '/eingangsrechnungen' },
  { key: 'proposal', label: 'Zu zahlen', to: '/eingangsrechnungen?stand=zu-zahlen' },
  { key: 'all', label: 'Alle', to: '/eingangsrechnungen?stand=alle' },
  { key: 'files', label: 'E-Rechnungen', to: '/e-rechnungen' },
] as const

export type InvoiceView = Exclude<(typeof views)[number]['key'], 'files'>

export function invoiceViewOf(stand: string | undefined): InvoiceView {
  return stand === 'zu-zahlen' ? 'proposal' : stand === 'alle' ? 'all' : 'entered'
}

export function InvoiceViews({ current }: { readonly current: InvoiceView | 'files' }) {
  const navigate = useNavigate()

  return (
    <div className="flex flex-wrap gap-2">
      {views.map(({ key, label, to }) => (
        <Chip
          key={key}
          pressed={current === key}
          onPress={() => {
            void navigate({ to })
          }}
        >
          {label}
        </Chip>
      ))}
    </div>
  )
}
