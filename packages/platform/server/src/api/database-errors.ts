import {
  type ArgumentsHost,
  BadRequestException,
  Catch,
  ConflictException,
  type ExceptionFilter,
  ForbiddenException,
  HttpException,
  InternalServerErrorException,
  PayloadTooLargeException,
  ServiceUnavailableException,
} from '@nestjs/common'
import type { Response } from 'express'

/** The PostgreSQL error codes that mean the caller sent something wrong. */
const badRequestCodes = new Set([
  '22P02', // invalid_text_representation, e.g. a malformed uuid
  '23502', // not_null_violation
  '23503', // foreign_key_violation
  '23505', // unique_violation
  '23514', // check_violation
  '22007', // invalid_datetime_format
  '22008', // datetime_field_overflow: 2026-02-30, or the year 0
  // A NUL in a text, which PostgreSQL holds in no text (opengewerk#1143).
  '22021', // character_not_in_repertoire, from a text column
  '22P05', // untranslatable_character, from a value of JSON
])

/** What a caller reads when what it sent does not fit the model. */
export const notFittingTheModel = 'Die Angaben passen nicht zum Datenmodell.'

/**
 * Whether a value a client sent holds a NUL anywhere, in a text or a key, at
 * any depth. For the routes that hand what they get to the database past the
 * filter (`DatabaseExceptionFilter`), which is the authentication of
 * better-auth: PostgreSQL holds a NUL in no text and would answer 500 there
 * (opengewerk#1143).
 */
export function holdsNul(value: unknown): boolean {
  const waiting: unknown[] = [value]

  while (waiting.length > 0) {
    const next = waiting.pop()

    if (typeof next === 'string') {
      if (next.includes('\u0000')) {
        return true
      }
    } else if (next !== null && typeof next === 'object') {
      for (const [key, item] of Object.entries(next)) {
        if (key.includes('\u0000')) {
          return true
        }

        waiting.push(item)
      }
    }
  }

  return false
}

/** insufficient_privilege. What a row level security policy answers with. */
const rowLevelSecurity = '42501'

/**
 * deadlock_detected and serialization_failure: the transaction met another
 * one, and PostgreSQL broke it off and took back all it wrote. Nothing was
 * wrong with the request, and the same one again goes through: a 503 with a
 * sentence for the person who sent it. It names no operation, so a device
 * does not keep one as refused: what it sent stays in its outbox, and the
 * next round sends it, once the network comes back, the button is pressed or
 * the next change waits (opengewerk#1138). Nothing sends it again from here
 * by itself.
 */
const brokenOffCodes = new Set(['40P01', '40001'])

function brokenOff(error: unknown): boolean {
  const code = databaseCode(error)

  return code !== undefined && brokenOffCodes.has(code)
}

/**
 * The classes the foundation itself raises, where the call was well formed
 * and the state of the data is what refuses it. A conflict and not a bad
 * request: an instance that has been set up is past the point where it could
 * be set up again.
 *
 * An application adds its own, one code per sentence. The message travels back
 * with them, which is safe here and useful: these are sentences somebody wrote
 * for the person about to learn why a thing can no longer be done.
 */
const foundationConflicts: Readonly<Record<string, string>> = {
  OG003: 'Diese Instanz ist bereits eingerichtet.',
  // What a route could not have let through about the roles of a tenant
  // (opengewerk/opengewerk-haustechnik#346), from the trigger on them.
  OG004:
    'Eine Rolle, die einen Mandanten führt, behält jedes Recht und den zweiten Faktor und wird nicht entfernt.',
  OG005:
    'Eine Rolle, die noch einem Zugang oder einer offenen Einladung zugeordnet ist, wird nicht entfernt.',
  // A value of the log that cannot be blacked out (ADR 0013): the entry is not
  // there, the value is empty or gone already, or the entry is no longer as it
  // was written.
  OG006: 'Dieser Wert lässt sich nicht schwärzen.',
}

/** The code PostgreSQL answered with, from the error or the one drizzle wraps. */
export function databaseCode(error: unknown): string | undefined {
  // Drizzle wraps the driver error and keeps the original as the cause.
  const candidates = [error, (error as { cause?: unknown }).cause]

  for (const candidate of candidates) {
    const code = (candidate as { code?: unknown } | undefined)?.code

    if (typeof code === 'string') {
      return code
    }
  }

  return undefined
}

/** The sentence the database raised, or the one that stands in for it. */
function databaseMessage(error: unknown, fallback: string): string {
  const candidates = [error, (error as { cause?: unknown }).cause]

  for (const candidate of candidates) {
    const message = (candidate as { message?: unknown } | undefined)?.message

    if (typeof message === 'string' && !message.startsWith('Failed query')) {
      return message
    }
  }

  return fallback
}

/**
 * Whether the database refused a row for the named unique index. The driver
 * names the index of a unique violation; Drizzle keeps the driver's error as
 * the cause. For the routes that answer a duplicate with a sentence of their
 * own.
 */
export function isUniqueViolation(error: unknown, index: string): boolean {
  for (const candidate of [error, (error as { cause?: unknown } | undefined)?.cause]) {
    const found = candidate as { code?: unknown; constraint?: unknown } | undefined

    if (found?.code === '23505' && found.constraint === index) {
      return true
    }
  }

  return false
}

/** The translation and the filter around it, bound to one application's conflicts. */
export interface DatabaseErrors {
  /**
   * Turns database errors into answers a caller can act on. Without this a
   * missing field comes back as a 500, which tells the caller that we broke
   * rather than that they did.
   *
   * A policy violation becomes a 403 and says nothing else. Whether the row
   * exists in another tenant is not the caller's business, and an error
   * message that distinguished the two would answer exactly that question.
   *
   * A function beside the filter and not only inside it, for a caller that has
   * to add to the answer before it goes: the sync, which names the operation a
   * transmission was refused over.
   */
  answerFor(error: unknown): HttpException
  /** The filter an application registers for every route. Takes no arguments. */
  readonly DatabaseExceptionFilter: new () => ExceptionFilter
}

/**
 * @param conflicts the error classes this application raises in its own
 *   triggers and functions, each with the sentence that stands in when the
 *   database gave none.
 */
export function databaseErrors(conflicts: Readonly<Record<string, string>> = {}): DatabaseErrors {
  const ourConflicts = new Map(Object.entries({ ...foundationConflicts, ...conflicts }))

  function answerFor(error: unknown): HttpException {
    if (error instanceof HttpException) {
      return error
    }

    // Not the database, but it lands here as well: the body parser refusing a
    // body over its limit, which a person can cause by picking the wrong file.
    // Without this it would read as a 500.
    if ((error as { type?: unknown } | undefined)?.type === 'entity.too.large') {
      return new PayloadTooLargeException('Die Anfrage ist zu groß.')
    }

    const code = databaseCode(error)

    if (code === rowLevelSecurity) {
      return new ForbiddenException('Kein Zugriff auf diesen Datensatz.')
    }

    if (brokenOff(error)) {
      return new ServiceUnavailableException(
        'Gleichzeitig wurde etwas anderes gespeichert. Geändert ist nichts, bitte noch einmal versuchen.',
      )
    }

    const conflict = code === undefined ? undefined : ourConflicts.get(code)

    if (conflict !== undefined) {
      return new ConflictException(databaseMessage(error, conflict))
    }

    if (code && badRequestCodes.has(code)) {
      return new BadRequestException(notFittingTheModel)
    }

    return new InternalServerErrorException()
  }

  @Catch()
  class DatabaseExceptionFilter implements ExceptionFilter {
    catch(error: unknown, host: ArgumentsHost): void {
      const response = host.switchToHttp().getResponse<Response>()
      const translated = answerFor(error)

      // An error this filter does not know becomes a 500 that says nothing, so
      // it has to be said somewhere else: in the log of the server, with its
      // stack, or nobody learns what broke (#694). Registered for every route,
      // this filter stands in for the one of Nest that would have logged it.
      // What it knows, a refusal of the database or a body too large, is the
      // doing of the caller and stays out of the log. A transaction broken
      // off is said there in a sentence of its own: it changed nothing, and
      // it tells of locks that meet.
      if (brokenOff(error)) {
        console.error(
          'Eine Anfrage traf sich mit einer anderen und wurde abgebrochen; geändert hat sie nichts.',
          error,
        )
      } else if (translated.getStatus() >= 500 && !(error instanceof HttpException)) {
        console.error('Eine Anfrage scheiterte an einem unbekannten Fehler.', error)
      }

      response.status(translated.getStatus()).json(translated.getResponse())
    }
  }

  return { answerFor, DatabaseExceptionFilter }
}
