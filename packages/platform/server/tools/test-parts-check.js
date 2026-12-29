import { execFileSync } from 'node:child_process'
import { readdirSync, readFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { pathToFileURL } from 'node:url'

/**
 * Whether the parts of the tests together ran every test file, and each once
 * (opengewerk#1454). A part nobody entered in the workflow, a package without a
 * job or two jobs with the same part would leave tests out, and every job there
 * is would still be green. So it is held against what the parts say they ran and
 * not against how the workflow is written.
 *
 *   node test-parts-check.js <folder with the reports> <folder with packages>…
 *
 * A report is what `vitest run --reporter=json` writes, named after its part:
 * `server-1.json`. It needs nothing but Node, so the job that calls it installs
 * nothing.
 */

/** What git knows as a test file, the way the packages name theirs. */
const testFiles = ['*.test.ts', '*.test.tsx', '*.test.js']

/** How much longer the longest part of a package may take than its shortest. */
const uneven = 1.6

/**
 * @typedef {object} Part
 * @property {string} name
 * @property {number} minutes
 * @property {readonly string[]} files
 */

/**
 * What a part says it ran. The paths in the report are those of the machine it
 * ran on, so each is told by how it ends.
 *
 * @param {string} name
 * @param {{ startTime: number, testResults: { name: string, endTime: number }[] }} report
 * @returns {Part}
 */
export function partFrom(name, report) {
  const ends = report.testResults.map(({ endTime }) => endTime)

  return {
    name,
    minutes: (Math.max(report.startTime, ...ends) - report.startTime) / 60_000,
    files: report.testResults.map((one) => one.name.replaceAll('\\', '/')),
  }
}

/**
 * What is wrong with the parts, one sentence for each file; none where every
 * file ran once.
 *
 * @param {readonly Part[]} parts
 * @param {readonly string[]} files The test files there are, from the root of the repository.
 */
export function problemsOf(parts, files) {
  return files.flatMap((file) => {
    const ranIn = parts.flatMap(({ name, files: ran }) =>
      ran.filter((one) => one === file || one.endsWith(`/${file}`)).map(() => name),
    )

    if (ranIn.length === 0) {
      return [`${file} lief in keinem Teil.`]
    }

    return ranIn.length > 1 ? [`${file} lief mehrmals: ${ranIn.join(', ')}.`] : []
  })
}

/**
 * The packages whose parts take so differently long that their times are worth
 * writing down anew. Nothing is wrong with the tests then, it only takes longer.
 *
 * @param {readonly Part[]} parts
 */
export function unevenOf(parts) {
  const packages = new Map()

  for (const { name, minutes } of parts) {
    const of = name.replace(/-\d+$/, '')

    packages.set(of, [...(packages.get(of) ?? []), minutes])
  }

  return [...packages]
    .filter(([, all]) => Math.max(...all) > uneven * Math.min(...all))
    .map(([of]) => of)
}

/** @param {string} folder */
function filesIn(folder) {
  // A folder of a submodule is asked in the submodule, which knows its own files.
  return execFileSync('git', ['-C', folder, 'ls-files', '-z', '--', ...testFiles], {
    encoding: 'utf8',
  })
    .split('\0')
    .filter((file) => file !== '')
    .map((file) => `${folder}/${file}`)
}

/**
 * @param {string} reports
 * @param {readonly string[]} folders
 */
function check(reports, folders) {
  const parts = readdirSync(reports)
    .filter((file) => file.endsWith('.json'))
    .sort()
    .map((file) =>
      partFrom(basename(file, '.json'), JSON.parse(readFileSync(join(reports, file), 'utf8'))),
    )
  const files = folders.flatMap(filesIn)
  const problems = problemsOf(parts, files)

  for (const { name, minutes, files: ran } of parts) {
    console.log(`${name}: ${String(ran.length)} Dateien, ${minutes.toFixed(1)} Minuten`)
  }

  for (const of of unevenOf(parts)) {
    console.log(
      `::warning title=Teile der Tests::Die Teile von ${of} dauern sehr verschieden lang. Neue Zeiten gehören in die Datei test-seconds.json des Pakets.`,
    )
  }

  if (files.length === 0 || problems.length > 0) {
    console.log(files.length === 0 ? 'Keine Testdatei gefunden.' : problems.join('\n'))
    process.exitCode = 1

    return
  }

  console.log(`Alle ${String(files.length)} Testdateien liefen genau einmal.`)
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [reports, ...folders] = process.argv.slice(2)

  check(reports ?? '', folders)
}
