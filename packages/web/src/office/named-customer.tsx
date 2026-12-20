import { SelectField } from '@opengewerk/platform-web'
import { useRecords } from '@opengewerk/platform-web/sync'
import { useMemo } from 'react'

/**
 * The customer a text of the books is about (#1291): a line of the cash book
 * without an invoice, or an opening booking. Neither has another key to him,
 * so an answer under Art. 15 DSGVO finds it only when he is named here, and
 * neither text is ever changed afterwards.
 */
export function NamedCustomerField({
  value,
  textLabel,
  onChange,
}: {
  readonly value: string
  /** What the form calls the text a name does not belong in. */
  readonly textLabel: string
  readonly onChange: (customerId: string) => void
}) {
  const customers = useRecords('customers')
  const options = useMemo(
    () =>
      customers
        .filter((customer) => customer['deletedAt'] === null || customer['deletedAt'] === undefined)
        .map((customer) => ({
          value: String(customer['id']),
          label: String(customer['name'] ?? ''),
        }))
        .sort((left, right) => left.label.localeCompare(right.label, 'de')),
    [customers],
  )

  return (
    <SelectField
      label="Kunde"
      value={value}
      options={[{ value: '', label: 'Betrifft keinen Kunden' }, ...options]}
      hint={`Geht es um einen Kunden, ihn hier wählen und nicht im Feld „${textLabel}“ nennen: Nur so findet eine Auskunft nach Art. 15 DSGVO den Eintrag, und der Text lässt sich später nicht mehr ändern.`}
      onChange={onChange}
    />
  )
}

/** The name of a customer a text of the books is about, or null for none this device knows. */
export function useCustomerNames(): (customerId: string | null) => string | null {
  const customers = useRecords('customers')
  const names = useMemo(
    () =>
      new Map(
        customers.map((customer) => [String(customer['id']), String(customer['name'] ?? '')]),
      ),
    [customers],
  )

  return (customerId) => (customerId === null ? null : (names.get(customerId) ?? null))
}
