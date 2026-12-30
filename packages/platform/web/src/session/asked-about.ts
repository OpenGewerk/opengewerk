import { useState } from 'react'

/**
 * Whether a question about something that is read anew while it is open is
 * asked, "Mailserver entfernen?" for one. It was asked `about` what stood there
 * then: once somebody else has set another one, it has to be asked anew.
 */
export function useAskedAbout(about: string): readonly [boolean, (asking: boolean) => void] {
  const [asked, setAsked] = useState<string | null>(null)

  if (asked !== null && asked !== about) {
    setAsked(null)
  }

  return [
    asked === about,
    (asking) => {
      setAsked(asking ? about : null)
    },
  ]
}
