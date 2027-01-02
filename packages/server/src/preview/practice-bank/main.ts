import { PreviewRefused, refuseProduction } from '../refuse-production.js'
import { startPracticeBank } from './practice-bank.js'

/**
 * The practice bank on its own, in a container next to the preview: on every
 * interface of the container, whose port is bound to 127.0.0.1 of this machine
 * and to nothing else.
 */

/** The PIN the preview keeps for it. Made up, as everything about this bank. */
const pin = process.env['PRACTICE_BANK_PIN'] ?? 'probe-4711'

try {
  refuseProduction()

  const bank = await startPracticeBank({ host: '0.0.0.0', port: 8080, pin })

  for (const signal of ['SIGTERM', 'SIGINT'] as const) {
    process.once(signal, () => {
      void bank.stop()
    })
  }

  console.info('Die Übungsbank läuft. Alles an ihr ist erfunden.')
} catch (error) {
  console.error(
    error instanceof PreviewRefused ? error.message : 'Die Übungsbank konnte nicht starten.',
  )
  process.exitCode = 1
}
