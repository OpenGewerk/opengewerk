import { mergeConfig } from 'vitest/config'
import { shared } from '../../../vitest.shared.js'
import seconds from './test-seconds.json' with { type: 'json' }
import { inPartsByTime } from './tools/test-parts.js'

export default mergeConfig(shared, {
  test: {
    name: 'platform-server',
    include: ['src/**/*.test.ts', 'tools/**/*.test.js'],
    environment: 'node',
    setupFiles: ['./test-setup.ts'],
    // The tests that talk to a database share one and empty it before they
    // run. Side by side they would pull the schema out from under each other.
    // The same database is the one the tests of an application use, which is
    // why `turbo.json` runs these first and never beside them.
    fileParallelism: false,
    // Which file goes into which part of the CI, by how long it took there.
    // Only `--shard` asks; a normal run takes every file.
    sequence: { sequencer: inPartsByTime(seconds) },
    // Measured against the slowest machine a test runs on, not the fastest: a
    // test that migrates a real database went past the five seconds Vitest
    // gives on a busy CI runner.
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
})
