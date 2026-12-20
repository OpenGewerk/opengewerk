import react from '@vitejs/plugin-react'
import { mergeConfig } from 'vitest/config'
import { shared } from '../../vitest.shared.js'

export default mergeConfig(shared, {
  plugins: [react()],
  test: {
    name: 'web',
    setupFiles: ['./test-setup.ts'],
    environment: 'happy-dom',
    // Without this a `?raw` import of a stylesheet comes back as an empty
    // string: vitest replaces CSS with a stub unless it is told to process it,
    // and the suffix does not get past that. The contrast test reads the token
    // file that way, so a silent empty string would turn it into a test that
    // checks nothing and still passes.
    css: true,
    // The one file that imports the virtual module of the PWA plugin, which
    // exists only while vite builds. Vitest cannot read it, with a test or
    // without, and would drop it from the report with an error in the log.
    coverage: { exclude: ['src/entry/register.ts'] },
  },
})
