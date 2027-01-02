/**
 * What a business reads about a fetch from its bank that brought nothing
 * (#1461). Every sentence of it stands here and nowhere else: the page shows
 * them, and the server answers a click with them where a fetch cannot begin.
 */

/** Why a fetch brought nothing. No sentence of the bank is among it, nor one of its codes. */
export type BankFetchFailure =
  | 'refused'
  | 'approval'
  | 'no_camt'
  | 'no_account'
  /** Nothing that counts went out, or the bank had answered the question by then. */
  | 'unreachable'
  /** The PIN went out, and what became of it nobody knows. */
  | 'no_answer'
  | 'unreadable'
  | 'failed'

/** What there is to say: how a fetch failed, why there is no other one, or that one runs. */
export type BankFetchNote = BankFetchFailure | 'locked' | 'locked_unclear' | 'running'

export interface BankFetchSentences {
  readonly said: string
  /** What to do now, for whoever may fetch and read a statement in: it is one right. */
  readonly advice: string | null
}

const unchanged = 'Deine Umsätze sind unverändert.'
const notAgain = 'Zur Sicherheit versucht OpenGewerk es mit dieser PIN nicht noch einmal.'
const readInstead = 'Bitte lies solange einen Kontoauszug ein.'
const later = 'Bitte versuche es später noch einmal.'
const laterOrReadIn =
  'Bitte versuche es später noch einmal oder lies solange einen Kontoauszug ein.'
const lastTryWarning =
  'Achtung: Kommt nach der nächsten Anmeldung keine klare Antwort, ' +
  'sperrt OpenGewerk den Abruf zur Sicherheit.'

export const bankFetchSentences: Readonly<Record<BankFetchNote, BankFetchSentences>> = {
  running: {
    said:
      'Es läuft schon ein Abruf. Jemand aus deinem Betrieb hat ihn gestartet. ' +
      'Bitte warte, bis er fertig ist. Danach siehst du hier die neuen Umsätze.',
    advice: null,
  },
  locked: {
    said: `Die Bank hat die Anmeldung abgelehnt. ${notAgain} ${unchanged}`,
    advice: readInstead,
  },
  locked_unclear: {
    said: `Es ist unklar, ob die Bank deine PIN angenommen hat. ${notAgain} ${unchanged}`,
    advice: readInstead,
  },
  refused: { said: `Die Bank hat den Abruf abgelehnt. ${unchanged}`, advice: readInstead },
  approval: {
    said:
      'Die Bank verlangt eine Freigabe. Das kann OpenGewerk noch nicht. ' +
      'Der Abruf ist beendet, deine Umsätze sind unverändert.',
    advice: readInstead,
  },
  no_camt: {
    said:
      'Deine Bank bietet für dieses Konto kein CAMT an. Ein Abruf ist deshalb nicht möglich. ' +
      '„Kontoauszug einlesen“ geht weiter, wenn deine Bank im Online-Banking eine CAMT-Datei anbietet.',
    advice: null,
  },
  no_account: {
    said: `Die Bank kennt das Konto zu diesem Zugang nicht. ${unchanged}`,
    advice: readInstead,
  },
  unreachable: { said: `Die Bank ist gerade nicht erreichbar. ${unchanged}`, advice: later },
  no_answer: { said: `Die Bank hat nicht geantwortet. ${unchanged}`, advice: later },
  unreadable: {
    said: `Die Antwort der Bank lässt sich nicht lesen. ${unchanged}`,
    advice: readInstead,
  },
  failed: { said: `Der Abruf hat nicht geklappt. ${unchanged}`, advice: later },
}

/**
 * What to say of a fetch that is over, or null where it went well. A lock
 * comes before how the last one ended: with a login the bank refused it says
 * so, and with anything else that nobody knows whether it did.
 */
export function bankFetchNote(
  locked: boolean,
  failure: BankFetchFailure | null,
): Exclude<BankFetchNote, 'running'> | null {
  if (locked) {
    return failure === 'refused' ? 'locked' : 'locked_unclear'
  }

  // A page older than its server may be told of a kind it does not know.
  return failure === null ? null : failure in bankFetchSentences ? failure : 'failed'
}

/** Whether a click would bring nothing, so that there is none to make. */
export const bankFetchBarred = (note: BankFetchNote | null): boolean =>
  note === 'locked' || note === 'locked_unclear' || note === 'no_camt'

/**
 * What to do now, or null where there is nothing to say. With `lastTry` an
 * answer was missing once, and the next time locks: that is told with
 * whatever else there is, because the last fetch may have ended otherwise
 * since. A bank may stay silent for good to the question whether it is there,
 * so there is another way than trying again.
 */
export function bankFetchAdvice(note: BankFetchNote, lastTry: boolean): string | null {
  const { advice } = bankFetchSentences[note]

  return !lastTry || note === 'running' || bankFetchBarred(note)
    ? advice
    : `${advice === later ? laterOrReadIn : (advice ?? '')} ${lastTryWarning}`.trim()
}
