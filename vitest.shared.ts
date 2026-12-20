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
    // test run keeps its speed. The include is what makes a file no test
    // loads count as uncovered instead of missing from the report; it names
    // code only, because the data files beside it have no lines to run.
    // Cobertura is the format GitHub reads, the table is for a person.
    coverage: {
      provider: 'v8',
      reporter: ['text', 'cobertura'],
      include: ['src/**/*.{ts,tsx}'],
    },
  },
})

export default shared
