import { defineConfig } from 'vitest/config'

// One base for every package: same reporters, same timeouts, same file
// pattern. A package overrides what its own side needs (an environment, a
// transformer) and inherits the rest, so a change here reaches all of them.
export const shared = defineConfig({
  test: {
    include: ['src/**/*.test.ts', 'src/**/*.test.tsx'],
    // Globals stay off. An explicit import from 'vitest' is what lets the
    // domain package keep an empty `types` list in its tsconfig.
    globals: false,
    clearMocks: true,
    // Coverage stays off unless asked for with `--coverage`, so the normal
    // test run keeps its speed. When asked for, cobertura is the format that
    // automation reads, and v8 is the engine Node already carries, so no
    // instrumentation step has to run before the tests do.
    coverage: {
      provider: 'v8',
      reporter: ['text', 'cobertura'],
      include: ['src/**'],
    },
  },
})

export default shared
