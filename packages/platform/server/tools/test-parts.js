import { relative, sep } from 'node:path'

import { BaseSequencer } from 'vitest/node'

/**
 * The tests of a package in parts that take about as long, for the jobs of the
 * CI that run side by side, each with a database of its own (opengewerk#1454).
 *
 * Vitest splits by the name of a file, equally many into each part. Where one
 * file takes minutes and most take a second, one part then runs as long as all
 * the others together.
 */

/**
 * Which files each part runs: the longest first, each into the part that has the
 * least to do by then. Every file is in exactly one, also one whose time nobody
 * wrote down, and the same files and times give the same parts on every machine.
 *
 * @param {readonly string[]} files
 * @param {number} count
 * @param {{ readonly files: Readonly<Record<string, number>>, readonly otherwise: number }} seconds
 *   What the slow files take, and what is counted for any other.
 * @returns {string[][]}
 */
export function partsOf(files, count, seconds) {
  const parts = Array.from({ length: count }, () => ({
    takes: 0,
    files: /** @type {string[]} */ ([]),
  }))
  const takes = (/** @type {string} */ file) => seconds.files[file] ?? seconds.otherwise
  const longestFirst = [...files].sort(
    (left, right) => takes(right) - takes(left) || (left < right ? -1 : 1),
  )

  for (const file of longestFirst) {
    const next = parts.reduce((least, part) => (part.takes < least.takes ? part : least))

    next.files.push(file)
    next.takes += takes(file)
  }

  return parts.map((part) => part.files)
}

/**
 * What `sequence.sequencer` of a package takes, so that `vitest run --shard=1/4`
 * runs the first of four such parts. Without `--shard` nothing changes.
 *
 * @param {{ readonly files: Readonly<Record<string, number>>, readonly otherwise: number }} seconds
 *   The files by their path from the folder of the package, with forward slashes.
 */
export function inPartsByTime(seconds) {
  return class extends BaseSequencer {
    /** @param {import('vitest/node').TestSpecification[]} specifications */
    async shard(specifications) {
      const { root, shard } = this.ctx.config

      if (!shard) {
        return specifications
      }

      const named = new Map(
        specifications.map((one) => [relative(root, one.moduleId).split(sep).join('/'), one]),
      )
      const mine = partsOf([...named.keys()], shard.count, seconds)[shard.index - 1] ?? []

      return mine.flatMap((file) => named.get(file) ?? [])
    }
  }
}
