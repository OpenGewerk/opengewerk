// The reader of DATANORM (opengewerk#297), the foundation's since both
// applications import articles from it (opengewerk-haustechnik#652): the
// characters, the archives, the records and the catalogue a delivery makes.
// What an application keeps of it, and how it compares the catalogue with
// what it holds, stays with the application.
export { type DatanormCharset, charsetOf, decodeDatanorm } from './charset.js'
export * from './catalogue.js'
export * from './read.js'
export * from './records.js'
export { unitOf } from './units.js'
export { deliveryTooLarge, largestUnpackedBytes, unzipDelivery, type DeliveryEntry } from './zip.js'
