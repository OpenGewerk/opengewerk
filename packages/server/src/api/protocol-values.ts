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
 * missing. So does the signature of that side, `<field>_signature`, whose
 * name the screen starts from the same customer: it stays signed on its day,
 * without the name and without the drawing. The protocol itself stays as it
 * was signed; only this print leaves the values out.
 */
export function readableValues(
  definition: Pick<FormDefinition, 'fromStructure'>,
  values: FormValues,
  identity: Parameters<typeof isAllowed>[0],
): FormValues {
  const withheld = Object.entries(definition.fromStructure ?? {}).flatMap(([key, figure]) => {
    const right = figureRights[figure]

    if (!right || isAllowed(identity, right)) {
      return []
    }

    const notice = `${permissionLabel[right]} darf dieser Zugang nicht, deshalb steht hier nichts`
    const signature = values[`${key}_signature`]

    return [
      ...(values[key] === undefined ? [] : [[key, notice] as const]),
      ...(signature && typeof signature === 'object' && 'path' in signature
        ? [[`${key}_signature`, { ...signature, name: notice, path: '' }] as const]
        : []),
    ]
  })

  return withheld.length === 0 ? values : { ...values, ...Object.fromEntries(withheld) }
}
