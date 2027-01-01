import {
  backupTimeProblem,
  type InstanceSettingsView,
  mailHostProblem,
  tenantStorageProblem,
} from '@opengewerk/platform-domain'
import { notifyManager, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Check, TriangleAlert } from 'lucide-react'
import { type FormEvent, useState } from 'react'

import { useInstanceSentences } from '../application.js'
import { Button } from '../components/button.js'
import { Field, TextArea } from '../components/field.js'
import { Panel } from '../components/panel.js'
import { date } from '../format.js'
import { AsRead } from '../office/from-before.js'
import { NoteBox } from '../office/kit.js'
import { Saved, SettingsText } from '../office/settings.js'
import { useFollowingDraft } from '../session/following-draft.js'
import { instanceBackup, instanceSettings, saveInstanceSettings } from '../session/instance.js'
import { readAnew, readWhereLost } from '../session/read-anew.js'
import { RequestRefused } from '../sync/transport.js'
import { InstancePage } from './frame.js'
import { InstanceMailServer } from './mail-server.js'
import { InstanceSigning } from './signing.js'

function saidWhy(error: unknown, fallback: string): string {
  return error instanceof RequestRefused ? error.message : fallback
}

/** One server per line, blank lines and spaces around them left out. */
function hostsOf(text: string): readonly string[] {
  return [
    ...new Set(
      text
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => line !== ''),
    ),
  ]
}

/** The servers as their field shows them. */
const hostsAsTyped = (settings: InstanceSettingsView) => ({
  text: settings.mailInternalHosts.join('\n'),
})

/**
 * What holds for every tenant on the instance (#188), `instanz_einstellungen()`
 * of the canvas: the mail servers in the own network a tenant may send
 * through, and the hour of the nightly backup. Both were a line in the `.env`
 * or fixed in a script before, and both belong to the instance and to no
 * tenant on it; in the settings of one, whoever leads it would decide for all.
 */
export function InstanceSettingsScreen() {
  const sentences = useInstanceSentences().settings
  const settings = useQuery({ queryKey: ['instance-settings'], queryFn: instanceSettings })

  return (
    <InstancePage title="Einstellungen" sub={sentences.what}>
      <InstanceMailServer />
      <AsRead asked={settings} otherwise="Die Einstellungen kamen nicht an.">
        {(read) => (
          <>
            <MailHosts settings={read} />
            <BackupTime settings={read} />
            <TenantLimits settings={read} />
          </>
        )}
      </AsRead>
      <InstanceSigning />
    </InstancePage>
  )
}

/**
 * Saves some of the settings. Of the answer only those go into what is shown:
 * three forms save on their own, and an answer that comes late still says what
 * stood in the others before. Where reading them anew has failed, it goes nowhere:
 * the forms are held until all of it is read, and an answer would open them again
 * over what stood in the others.
 *
 * Done once whoever looks has been told, so that the form can go on from there.
 */
function useSave() {
  const queries = useQueryClient()

  return useMutation({
    mutationFn: saveInstanceSettings,
    onSuccess: async (saved, sent) => {
      // A reading from before the save would put the old values back.
      await queries.cancelQueries({ queryKey: ['instance-settings'] })

      if (queries.getQueryState(['instance-settings'])?.status === 'error') {
        await readAnew(queries, ['instance-settings'])
        return
      }

      queries.setQueryData<InstanceSettingsView>(['instance-settings'], (stood) =>
        stood === undefined
          ? saved
          : {
              ...stood,
              ...Object.fromEntries(Object.entries(saved).filter(([field]) => field in sent)),
            },
      )
      await new Promise<void>((resolve) => {
        notifyManager.schedule(resolve)
      })
    },
    onError: (error) => {
      void readWhereLost(queries, error, ['instance-settings'])
    },
  })
}

/**
 * The mail servers in the own network. That such a server is refused unless
 * it stands here is the foundation's rule and its sentence; how a tenant sends
 * its mail, and what the rule keeps it from, are said in the application's
 * word for a tenant.
 */
function MailHosts({ settings }: { readonly settings: InstanceSettingsView }) {
  const sentences = useInstanceSentences().settings
  const save = useSave()
  const [{ text }, setDraft, kept, saved, lost] = useFollowingDraft(hostsAsTyped(settings))
  const [trouble, setTrouble] = useState<string | null>(null)
  const hosts = hostsOf(text)
  const problem = hosts.map(mailHostProblem).find((found) => found !== null) ?? undefined
  const changed = hosts.join('\n') !== settings.mailInternalHosts.join('\n')

  function submit(event: FormEvent) {
    event.preventDefault()
    setTrouble(null)

    if (problem) {
      return
    }

    save.mutate(
      { mailInternalHosts: hosts },
      {
        onSuccess: (answer) => {
          kept({ text }, hostsAsTyped(answer))()
        },
        onError: (error) => {
          lost(error, { text })
          setTrouble(saidWhy(error, 'Die Mailserver ließen sich nicht speichern.'))
        },
      },
    )
  }

  return (
    <Panel title="Mailserver im eigenen Netz" roomy>
      <form noValidate onSubmit={submit} className="flex flex-col gap-3">
        <SettingsText muted>
          {`${sentences.mailOwnServer} Liegt der nicht im Internet, sondern im Netz dieser Instanz, wird er abgelehnt, außer er steht hier. ${sentences.mailNoWayIn}`}
        </SettingsText>
        <TextArea
          label="Freigegebene Mailserver"
          rows={4}
          value={text}
          spellCheck={false}
          readOnly={save.isPending}
          hint={
            settings.takenOverAt
              ? `Einer je Zeile, als Name oder Adresse, ohne Port. Übernommen aus MAIL_INTERNAL_HOSTS in der .env am ${date(settings.takenOverAt)}; seitdem gilt, was hier steht.`
              : 'Einer je Zeile, als Name oder Adresse, ohne Port.'
          }
          {...(problem ? { problem } : {})}
          onChange={(event) => {
            setDraft({ text: event.target.value })
          }}
        />
        {trouble ? (
          <p role="alert" className="text-[13px] font-semibold text-conflict">
            {trouble}
          </p>
        ) : null}
        <div className="flex flex-wrap items-center gap-2">
          {saved && trouble === null ? <Saved /> : null}
          <div className="grow" />
          <Button
            tone="primary"
            type="submit"
            icon={Check}
            disabled={!changed || problem !== undefined || save.isPending}
          >
            Speichern
          </Button>
        </div>
      </form>
    </Panel>
  )
}

/**
 * What the last backup is encrypted to, where that is to be changed (#1404),
 * and how: a key from before those that hold against a quantum computer goes
 * on working, so nothing else would ever ask for a new one. Nothing with a new
 * key, and nothing while it is not known.
 */
function BackupKeyNote() {
  const backup = useQuery({ queryKey: ['instance-backup'], queryFn: instanceBackup })
  const key = backup.data?.key

  if (key !== 'older' && key !== 'none') {
    return null
  }

  return (
    <NoteBox tone="waiting" icon={TriangleAlert}>
      {key === 'older' ? (
        <>
          Die letzte Sicherung ging an einen Schlüssel aus einer früheren Fassung. Ein künftiger
          Quantencomputer könnte sie lesen, auch eine Kopie, die schon heute jemand mitnimmt. Ein
          neues Paar macht <code>age-keygen -pq</code>; wie, steht in{' '}
          <code>docker/.env.example</code> bei <code>BACKUP_AGE_RECIPIENT</code>. Der alte private
          Schlüssel bleibt nötig, solange es Sicherungen gibt, die mit ihm verschlüsselt sind.
        </>
      ) : (
        <>
          Die letzte Sicherung liegt unverschlüsselt. Mit einem öffentlichen Schlüssel in{' '}
          <code>BACKUP_AGE_RECIPIENT</code> werden die nächsten verschlüsselt; wie, steht in{' '}
          <code>docker/.env.example</code>. Vorhandene Archive bleiben, wie sie sind.
        </>
      )}
    </NoteBox>
  )
}

function BackupTime({ settings }: { readonly settings: InstanceSettingsView }) {
  const save = useSave()
  const [{ time }, setDraft, kept, saved, lost] = useFollowingDraft({
    time: settings.backupTime,
  })
  const [trouble, setTrouble] = useState<string | null>(null)
  const problem = backupTimeProblem(time) ?? undefined
  const changed = time !== settings.backupTime

  function submit(event: FormEvent) {
    event.preventDefault()
    setTrouble(null)

    if (problem) {
      return
    }

    save.mutate(
      { backupTime: time },
      {
        onSuccess: (answer) => {
          kept({ time }, { time: answer.backupTime })()
        },
        onError: (error) => {
          lost(error, { time })
          setTrouble(saidWhy(error, 'Die Uhrzeit ließ sich nicht speichern.'))
        },
      },
    )
  }

  return (
    <Panel title="Nächtliche Sicherung" roomy>
      <form noValidate onSubmit={submit} className="flex flex-col gap-3">
        <SettingsText muted>
          Die Instanz sichert jeden Tag die Datenbank und den Dateispeicher, und vierzehn
          Generationen bleiben. War der Rechner zur Uhrzeit aus, holt sie die Sicherung nach, sobald
          er wieder läuft.
        </SettingsText>
        <BackupKeyNote />
        <div className="max-w-[140px] max-sm:max-w-none">
          <Field
            label="Uhrzeit"
            type="time"
            value={time}
            readOnly={save.isPending}
            {...(problem ? { problem } : {})}
            onChange={(event) => {
              setDraft({ time: event.target.value })
            }}
          />
        </div>
        <SettingsText small muted>
          Nach deutscher Zeit, Europe/Berlin. Eine Änderung gilt ab dem nächsten Termin.
        </SettingsText>
        {trouble ? (
          <p role="alert" className="text-[13px] font-semibold text-conflict">
            {trouble}
          </p>
        ) : null}
        <div className="flex flex-wrap items-center gap-2">
          {saved && trouble === null ? <Saved /> : null}
          <div className="grow" />
          <Button
            tone="primary"
            type="submit"
            icon={Check}
            disabled={!changed || problem !== undefined || save.isPending}
          >
            Speichern
          </Button>
        </div>
      </form>
    </Panel>
  )
}

/** A budget in bytes as the field shows it, in whole gigabytes; none is an empty field. */
function gigabytesOf(bytes: number | null): string {
  return bytes === null ? '' : String(Math.round(bytes / 1_000_000_000))
}

/** The limits as their fields show them. */
const limitsAsTyped = (settings: InstanceSettingsView) => ({
  gigabytes: gigabytesOf(settings.tenantStorageBytes),
  own: settings.ownTenantsAllowed,
})

/**
 * The budget of a tenant in the file store and whether whoever leads one
 * makes further ones of their own (B9 and N11 of the security audit). The
 * budget is typed in whole gigabytes and kept in bytes; nothing typed is no
 * limit, which is what an instance starts with.
 */
function TenantLimits({ settings }: { readonly settings: InstanceSettingsView }) {
  const sentences = useInstanceSentences().settings.tenantLimits
  const save = useSave()
  const [draft, setDraft, kept, saved, lost] = useFollowingDraft(limitsAsTyped(settings))
  const { gigabytes, own } = draft
  const [trouble, setTrouble] = useState<string | null>(null)
  const problem = tenantStorageProblem(gigabytes) ?? undefined
  const changed =
    gigabytes.trim() !== gigabytesOf(settings.tenantStorageBytes) ||
    own !== settings.ownTenantsAllowed

  function submit(event: FormEvent) {
    event.preventDefault()
    setTrouble(null)

    if (problem) {
      return
    }

    const typed = gigabytes.trim()

    save.mutate(
      {
        tenantStorageBytes: typed === '' ? null : Number(typed) * 1_000_000_000,
        ownTenantsAllowed: own,
      },
      {
        onSuccess: (answer) => {
          kept(draft, limitsAsTyped(answer))()
        },
        onError: (error) => {
          lost(error, draft)
          setTrouble(saidWhy(error, 'Die Grenzen ließen sich nicht speichern.'))
        },
      },
    )
  }

  return (
    <Panel title={sentences.title} roomy>
      <form noValidate onSubmit={submit} className="flex flex-col gap-3">
        <SettingsText muted>{sentences.what}</SettingsText>
        <div className="max-w-[160px] max-sm:max-w-none">
          <Field
            label={sentences.storageLabel}
            inputMode="numeric"
            value={gigabytes}
            readOnly={save.isPending}
            {...(problem ? { problem } : {})}
            onChange={(event) => {
              const { value } = event.target

              setDraft((before) => ({ ...before, gigabytes: value }))
            }}
          />
        </div>
        <SettingsText small muted>
          {sentences.storageHint}
        </SettingsText>
        <label className="flex items-start gap-2.5">
          <input
            type="checkbox"
            className="mt-0.5 size-4 shrink-0 accent-copper-solid"
            checked={own}
            disabled={save.isPending}
            onChange={(event) => {
              const { checked } = event.target

              setDraft((before) => ({ ...before, own: checked }))
            }}
          />
          <span className="text-[14px] leading-[1.4]">
            {sentences.ownLabel}
            <span className="block text-[13px] text-ink-muted">{sentences.ownHint}</span>
          </span>
        </label>
        {trouble ? (
          <p role="alert" className="text-[13px] font-semibold text-conflict">
            {trouble}
          </p>
        ) : null}
        <div className="flex flex-wrap items-center gap-2">
          {saved && trouble === null ? <Saved /> : null}
          <div className="grow" />
          <Button
            tone="primary"
            type="submit"
            icon={Check}
            disabled={!changed || problem !== undefined || save.isPending}
          >
            Speichern
          </Button>
        </div>
      </form>
    </Panel>
  )
}
