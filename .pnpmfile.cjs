'use strict'

/**
 * Takes the optional peer dependency on vitest off better-auth (#1202).
 *
 * better-auth names vitest for its test helpers, which the application does
 * not load. Because the server has vitest among its development dependencies,
 * pnpm resolved that peer with it, and `pnpm deploy --prod` took vitest into
 * the package of the image, with vite, happy-dom, ws and terser behind it. An
 * override does not reach a peer dependency, so the manifest is read without
 * it. Remove this once better-auth no longer names vitest as a peer.
 */
function readPackage(manifest) {
  if (manifest.name === 'better-auth') {
    if (manifest.peerDependencies) {
      delete manifest.peerDependencies.vitest
    }

    if (manifest.peerDependenciesMeta) {
      delete manifest.peerDependenciesMeta.vitest
    }
  }

  return manifest
}

module.exports = { hooks: { readPackage } }
