import { isAllowed } from '@opengewerk/domain'
import { and, isNotNull, not, or, type SQL, sql } from 'drizzle-orm'

import { tradeFormDefinitions } from '../forms/registry.js'
import { formRecords } from './schema/index.js'

/**
 * The forms that take the customer of the site into a field, with those
 * fields: the operator of a commissioning, the client of an acceptance, each
 * with name and address (`fromStructure` with `operator`). Their signature,
 * `<field>_signature`, carries the name the screen starts from the same
 * customer.
 */
const customerFields = tradeFormDefinitions.flatMap((definition) => {
  const fields = Object.entries(definition.fromStructure ?? {})
    .filter(([, figure]) => figure === 'operator')
    .map(([key]) => key)

  return fields.length === 0 ? [] : [{ key: definition.key, version: definition.version, fields }]
})

/**
 * Whether a protocol names the customer: one of those forms with the field
 * filled in or its signature there, never unknown (`coalesce`), since a
 * narrowing that is null keeps the row from everybody. Values of such a form
 * that are no JSON are taken to name them, so that nothing goes out that
 * nobody could look into.
 */
function namesTheCustomer(): SQL {
  const values = sql`${formRecords.values}::jsonb`
  const forms = customerFields.map(
    ({ key, version, fields }) =>
      sql`(${formRecords.definitionKey} = ${key} and ${formRecords.definitionVersion} = ${version} and (case when pg_input_is_valid(${formRecords.values}, 'jsonb') then (${sql.join(
        fields.map(
          (field) =>
            sql`coalesce(${values} ->> ${field}, '') <> '' or coalesce(jsonb_typeof(${values} -> ${`${field}_signature`}), '') = 'object'`,
        ),
        sql` or `,
      )}) else true end))`,
  )

  return forms.length === 0 ? sql`false` : sql`(${sql.join(forms, sql` or `)})`
}

/**
 * The protocols a person reads with the right to see installations alone
 * (GHSA-cf5m-c47g-5jrv), as the prints show them (GHSA-3j7w-89qg-mfxh): an
 * acceptance of a job without an installation only with the right to see
 * jobs, and a protocol that names the customer only with the right to see
 * customers. Undefined where the person may read them all.
 */
export function readableFormRecords(identity: Parameters<typeof isAllowed>[0]): SQL | undefined {
  const parts = [
    ...(isAllowed(identity, 'job.read')
      ? []
      : [or(isNotNull(formRecords.installationId), isNotNull(formRecords.applianceId))]),
    ...(isAllowed(identity, 'customer.read') ? [] : [not(namesTheCustomer())]),
  ]

  return parts.length === 0 ? undefined : and(...parts)
}

/**
 * What the narrowing above depends on, for the value a device compares
 * (`narrowed`): a device told another one drops the protocols it holds and
 * asks for them again, when one of the two rights comes or goes.
 */
export function formRecordRights(identity: Parameters<typeof isAllowed>[0]): string {
  return [
    isAllowed(identity, 'job.read') ? '' : 'no-jobs',
    isAllowed(identity, 'customer.read') ? '' : 'no-customers',
  ]
    .filter((part) => part !== '')
    .join(',')
}
