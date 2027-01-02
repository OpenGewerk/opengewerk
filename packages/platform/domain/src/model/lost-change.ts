/**
 * How a page and the server speak about a change whose answer never came
 * (opengewerk#1532).
 *
 * Nobody knows then whether the change is through, still on its way or lost.
 * Whoever saves again could be overtaken by it: the late one would write what
 * nobody wants any more, after the newer one was answered. So a page names
 * every change it sends, and with its next request the ones it has given up.
 * The server waits for one that is still running, and takes one that has not
 * arrived yet no more.
 */

/** The header that names a change, a UUID the page makes up for this one request. */
export const changeHeader = 'x-change'

/**
 * The header that names the changes a page has given up, separated by commas.
 * The server answers with the ones that can do nothing any more, and the page
 * stops naming those.
 */
export const givenUpHeader = 'x-given-up'

/** How many given up changes a page names at most, the latest ones. */
export const mostGivenUp = 20

/** The code of the refusal of a change that arrived after the page had given it up. */
export const changeGivenUp = 'change_given_up'
