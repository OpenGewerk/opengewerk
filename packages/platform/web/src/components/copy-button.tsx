import { Copy } from 'lucide-react'
import { useRef, useState } from 'react'

import { Button, type ButtonProps } from './button.js'

export interface CopyButtonProps extends Omit<ButtonProps, 'icon' | 'onClick'> {
  /** What goes to the clipboard. */
  readonly text: string
}

/**
 * A button that copies a text, and says so where it could not (#1513): a
 * browser may refuse it, and without a certificate it has no clipboard at all.
 * Whoever pastes afterwards would otherwise paste something from before, and a
 * link that is shown once would be gone. The sentence takes a line of its own:
 * in a row, the row has to wrap.
 */
export function CopyButton({ text, children, ...rest }: CopyButtonProps) {
  const [refused, setRefused] = useState<{ readonly text: string; readonly press: number } | null>(
    null,
  )
  const presses = useRef(0)

  async function copy(): Promise<void> {
    presses.current += 1

    const press = presses.current
    let copied = true

    try {
      await navigator.clipboard.writeText(text)
    } catch {
      copied = false
    }

    // Only the newest press says how it went: one before it may end after it, with another text.
    if (press === presses.current) {
      setRefused(copied ? null : { text, press })
    }
  }

  return (
    <>
      <Button
        icon={Copy}
        onClick={() => {
          void copy()
        }}
        {...rest}
      >
        {children}
      </Button>
      {/* Refused once more, said once more: a screen reader reads out a new element. */}
      {refused?.text === text ? (
        <p
          key={refused.press}
          role="alert"
          className="m-0 w-full text-body font-semibold text-conflict"
        >
          Kopieren ging nicht. Bitte den Text markieren und von Hand kopieren.
        </p>
      ) : null}
    </>
  )
}
