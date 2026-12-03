import {
  type FormDefinition,
  type FormValues,
  isAllowed,
  type Permission,
  permissionLabel,
} from '@opengewerk/domain'

/**
 * The right a figure of the structure that names somebody needs to be read.
 * The work of an acceptance names its job, and an acceptance prints only for
 * whoever may see jobs (`FormRecordsController`).
 */
const figureRights: Readonly<Record<string, Permission>> = {
  operator: 'customer.read',
}

/**
 * The values of a protocol as the person who prints it may read them
 * (GHSA-3j7w-89qg-mfxh). A field the form fills from the customer of the
 * site, the operator or the client with name and address, keeps its value
 * only with the right to see customers, and says otherwise which right is
 * missing. The protocol itself stays as it was signed; only this print leaves
 * the value out.
 */
export function readableValues(
  definition: Pick<FormDefinition, 'fromStructure'>,
  values: FormValues,
  identity: Parameters<typeof isAllowed>[0],
): FormValues {
  const withheld = Object.entries(definition.fromStructure ?? {}).flatMap(([key, figure]) => {
    const right = figureRights[figure]

    return right && values[key] !== undefined && !isAllowed(identity, right)
      ? [[key, `${permissionLabel[right]} darf dieser Zugang nicht, deshalb steht hier nichts`]]
      : []
  })

  return withheld.length === 0 ? values : { ...values, ...Object.fromEntries(withheld) }
}
