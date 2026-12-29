import { inPartsByTime } from '@opengewerk/platform-server/tools/test-parts'
import { mergeConfig } from 'vitest/config'
import { shared } from '../../vitest.shared.js'
import seconds from './test-seconds.json' with { type: 'json' }

export default mergeConfig(shared, {
  test: {
    name: 'server',
    environment: 'node',
    setupFiles: ['./test-setup.ts'],
    // The database tests share one database and empty it before they run.
    // Side by side they would pull the schema out from under each other.
    fileParallelism: false,
    // Which file goes into which part of the CI, by how long it took there.
    // Only `--shard` asks; a normal run takes every file.
    sequence: { sequencer: inPartsByTime(seconds) },
    // Vitest gives a test five seconds. Running every migration up and back
    // down takes about two and a half on a laptop and went past five on a
    // busy CI runner (#160), and a task test did the same once before. A test
    // that talks to the real database is measured against the slowest machine
    // it runs on, not against the fastest.
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
})
