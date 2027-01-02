/**
 * What a screen is put up anew for (#1530): another record in the address. The
 * router otherwise keeps the screen where only the id changes, with everything in
 * it, and an open form with what was typed for one record stood there for the next,
 * ready to be saved.
 */
export const anewForEachRecord = ({ params }: { readonly params: object }): object => params
