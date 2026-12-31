import { Copy } from 'lucide-react'
import { useState } from 'react'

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
  const [refused, setRefused] = useState<{ readonly text: string } | null>(null)
  const [times, setTimes] = useState(0)

  async function copy(): Promise<void> {
    try {
      await navigator.clipboard.writeText(text)
      // Another text may have been refused while this one was under way.
      setRefused((before) => (before?.text === text ? null : before))
    } catch {
      // Once more, said once more: a new element is what a screen reader reads out again.
      setTimes((before) => before + 1)
      setRefused({ text })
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
      {refused?.text === text ? (
        <p key={times} role="alert" className="m-0 w-full text-body font-semibold text-conflict">
          Kopieren ging nicht. Bitte den Text markieren und von Hand kopieren.
        </p>
      ) : null}
    </>
  )
}
