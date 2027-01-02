/**
 * What a screen is put up anew for (#1530): another record in the address. The
 * router otherwise keeps the screen where only the id changes, with everything in
 * it, and an open form with what was typed for one record stood there for the next,
 * ready to be saved.
 */
export const anewForEachRecord = ({ params }: { readonly params: object }): object => params

/**
 * For a page somebody goes through record by record without leaving it: a tree, or days
 * that are leafed through. What was pressed has to stay there, or the focus is lost with
 * it and begins at the top again. Such a page sees to it itself that nothing typed for one
 * record stands there for the next.
 */
export const staysForEachRecord = (): object => ({})
