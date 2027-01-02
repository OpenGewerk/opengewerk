/**
 * What a screen is put up anew for (#1530): another record in the address. The
 * router otherwise keeps the screen where only the id changes, with everything in
 * it, and an open form with what was typed for one record stood there for the next,
 * ready to be saved.
 */
export const anewForEachRecord = ({ params }: { readonly params: object }): object => params

/**
 * For a page somebody goes through record by record without leaving it: a tree, where the
 * focus is to stay on what was chosen, or days that are leafed through. Such a page sees to
 * it itself that nothing typed for one record stands there for the next.
 */
export const staysForEachRecord = (): object => ({})
