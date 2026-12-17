#!/usr/bin/env node
/**
 * Emit the CI matrix as GitHub Actions outputs.
 *
 * Two axes:
 *   fixtures — the cells each library claims in support.json. Adding an SDK
 *              means adding a directory and claiming it, with no workflow edit.
 *              A library with more than one release line also lists `lines`:
 *              `[{ "versions": "0.1.", "fixtures": [...] }, ...]`, oldest
 *              first. `fixtures` then holds each cell that one of its lines
 *              claims. `versions` is the start of each version of the line.
 *              A spec with a version takes the cells of its line. A
 *              dist-tag or a tarball takes the cells of the last line, which
 *              is the line of `main`. A release branch names its cells with
 *              --fixtures.
 *   specs    — what to test. A caller naming a package tests exactly that one.
 *              The scheduled drift run has no caller, so it falls back to every
 *              library in support.json at its published `latest`, which is the
 *              combination a new consumer would actually resolve today.
 *
 * Usage: node scripts/matrix.mjs [--package <name>] [--version <spec>]
 *                                [--fixtures <name,name>]
 *
 * The `cells` output lists each { fixture, spec } pair to run. Two libraries
 * can claim different cells, so the two axes alone would run a spec on a cell
 * that its library doesn't claim.
 */

import { appendFileSync, readdirSync, readFileSync } from 'node:fs'

const arg = (flag) => {
  const i = process.argv.indexOf(flag)
  return i === -1 ? undefined : process.argv[i + 1]
}

const support = JSON.parse(readFileSync('support.json', 'utf8'))

const allFixtures = readdirSync('fixtures', { withFileTypes: true })
  .filter((e) => e.isDirectory())
  .map((e) => e.name)
  .sort()

const pkg = arg('--package')
const specs = pkg
  ? [`${pkg}@${arg('--version') || 'latest'}`]
  : Object.keys(support.libraries)
      .map((name) => `${name}@latest`)
      .sort()

// A library declares which cells it supports. Running one it does not claim
// would paint a documented boundary as a build failure: inertia deliberately
// dropped SDK 54 when it narrowed to the SDK 57 band, and that is a fact to
// record, not a regression to chase.
const claimed = (name) => support.libraries[name]?.fixtures
const names = specs.map((s) => {
  const i = s.lastIndexOf('@')
  return i > 0 ? s.slice(0, i) : s
})

// A library that claims nothing used to fall back to every fixture on disk.
// That quietly re-enabled a dropped SDK and then reported the boundary as a red
// build — the exact outcome the paragraph above rejects. Fail instead: a new
// library has to state its band.
const unclaimed = names.filter((n) => !claimed(n))
if (unclaimed.length) {
  throw new Error(
    `support.json declares no "fixtures" for: ${unclaimed.join(', ')}. ` +
      'Add the SDK band each one supports.',
  )
}

const claimedFixtures = [...new Set(names.flatMap((n) => claimed(n)))].sort()

// The cells of one spec. A library with `lines` runs the cells of the line
// that holds the version. Only a plain version names a line: a dist-tag or a
// tarball is the newest code, so it takes the last line.
const versionOf = (spec) => spec.slice(spec.lastIndexOf('@') + 1)
const cellsOfSpec = (name, spec) => {
  const { lines } = support.libraries[name]
  if (!lines?.length) return claimed(name)
  const outside = lines
    .flatMap((line) => line.fixtures)
    .filter((f) => !claimed(name).includes(f))
  if (outside.length) {
    throw new Error(
      `support.json: a line of ${name} claims ${[...new Set(outside)].join(', ')}, ` +
        'but its "fixtures" list doesn\'t. List each cell of each line there.',
    )
  }
  // No semver here: the job that runs this script installs nothing.
  const version = versionOf(spec)
  if (!/^\d+\.\d+\.\d+/.test(version)) return lines.at(-1).fixtures
  const line = lines.find((l) => version.startsWith(l.versions))
  if (!line) {
    throw new Error(
      `support.json: no line of ${name} holds ${version}. ` +
        `Its lines are: ${lines.map((l) => l.versions).join(', ')}.`,
    )
  }
  return line.fixtures
}

// A caller can narrow the cells, but not add one. `web` gates a runtime that
// only the CLI fixture has, so it names that fixture. A release branch names
// the cells of its line. A named fixture that the library doesn't claim would
// run a documented boundary.
const only = (arg('--fixtures') ?? '')
  .split(',')
  .map((name) => name.trim())
  .filter(Boolean)
const notClaimed = only.filter((f) => !claimedFixtures.includes(f))
if (notClaimed.length) {
  throw new Error(
    `--fixtures names cells that ${names.join(', ')} doesn't claim: ${notClaimed.join(', ')}. ` +
      `support.json claims: ${claimedFixtures.join(', ')}.`,
  )
}
const cells = specs.flatMap((spec, i) =>
  (only.length ? [...new Set(only)] : cellsOfSpec(names[i], spec))
    .toSorted()
    .map((fixture) => ({ fixture, spec })),
)
const fixtures = [...new Set(cells.map((c) => c.fixture))].sort()

// A claimed fixture with no directory would silently shrink the matrix, so a
// typo would read as a pass.
const missing = fixtures.filter((f) => !allFixtures.includes(f))
if (missing.length) {
  throw new Error(
    `support.json claims fixtures that do not exist: ${missing.join(', ')}. ` +
      `fixtures/ holds: ${allFixtures.join(', ')}.`,
  )
}

const out = {
  fixtures: JSON.stringify(fixtures),
  specs: JSON.stringify(specs),
  cells: JSON.stringify(cells),
}
console.log(JSON.stringify(out, null, 2))

if (process.env.GITHUB_OUTPUT) {
  for (const [k, v] of Object.entries(out)) {
    appendFileSync(process.env.GITHUB_OUTPUT, `${k}=${v}\n`)
  }
}
