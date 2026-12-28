#!/usr/bin/env node
/**
 * Peer-dependency assertion for a fixture tree.
 *
 * The matrix's first question is "does this combination even resolve?".
 * We cannot ask the installer, because yarn classic answers it wrong:
 * given react-native 0.81.5 and `react-native-reanimated@>=4.0.0` it
 * installs Reanimated 4.6.0 — which demands react-native 0.83 - 0.87 —
 * prints the conflict as a warning, and exits 0. npm rejects the same
 * tree with ERESOLVE. Relying on the exit code would make every cell
 * green regardless of truth.
 *
 * So this reads the installed tree instead and checks it directly. That
 * is ground truth, and it works the same under yarn, npm, or pnpm.
 *
 * Usage: node scripts/check-peers.mjs <fixture-dir>
 * Exit 0 when every peer is satisfied, 1 otherwise.
 */

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import semver from 'semver'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')

const asJson = process.argv.includes('--json')
const fixtureDir = resolve(
  process.argv.slice(2).find((a) => !a.startsWith('--')) ?? '.',
)
const rootModules = join(fixtureDir, 'node_modules')

if (!existsSync(rootModules)) {
  console.error(`[check-peers] no node_modules in ${fixtureDir} — install first`)
  process.exit(1)
}

const readPkg = (dir) => {
  try {
    return JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
  } catch {
    return null
  }
}

/** Every installed package directory, nested and scoped ones included. */
const packageDirs = (modules) => {
  if (!existsSync(modules)) return []
  const out = []
  for (const entry of readdirSync(modules, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue
    const full = join(modules, entry.name)
    const dirs = entry.name.startsWith('@')
      ? readdirSync(full, { withFileTypes: true })
          .filter((scoped) => !scoped.name.startsWith('.'))
          .map((scoped) => join(full, scoped.name))
      : [full]
    for (const dir of dirs) {
      out.push(dir, ...packageDirs(join(dir, 'node_modules')))
    }
  }
  return out
}

/**
 * What `consumerDir` resolves for `dep`, as Node does: its own `node_modules`
 * first, then the one of each folder above it, up to the fixture.
 */
const resolveInstalled = (consumerDir, dep) => {
  for (let dir = consumerDir; ; dir = dirname(dir)) {
    const candidate = join(dir, 'node_modules', dep)
    if (existsSync(join(candidate, 'package.json'))) {
      return readPkg(candidate)?.version
    }
    if (dir === fixtureDir) return undefined
  }
}

/**
 * Known-benign missing peers, each with the evidence that justified it. An
 * exception counts only in the fixtures that its `seen` lists, because the
 * evidence is about those. It never excuses a peer of the wrong version.
 */
const exceptions = (() => {
  try {
    return JSON.parse(
      readFileSync(join(repoRoot, 'peer-exceptions.json'), 'utf8'),
    ).exceptions
  } catch {
    return []
  }
})().filter((e) => e.seen?.includes(relative(repoRoot, fixtureDir)))

const violations = []
const suppressed = []
const used = new Set()

for (const dir of packageDirs(rootModules)) {
  const pkg = readPkg(dir)
  if (!pkg?.peerDependencies) continue
  const optional = pkg.peerDependenciesMeta ?? {}

  const place = relative(rootModules, dir)
  const from =
    place === pkg.name
      ? `${pkg.name}@${pkg.version}`
      : `${pkg.name}@${pkg.version} (node_modules/${place})`

  for (const [dep, range] of Object.entries(pkg.peerDependencies)) {
    const installed = resolveInstalled(dir, dep)

    if (installed === undefined) {
      if (optional[dep]?.optional) continue
      const exception = exceptions.find(
        (e) => e.from === pkg.name && e.peer === dep,
      )
      if (exception) used.add(exception)
      ;(exception ? suppressed : violations).push({
        from,
        dep,
        range,
        got: null,
      })
      continue
    }
    // `*` and workspace protocols accept anything.
    if (range === '*' || range.startsWith('workspace:')) continue
    if (!semver.satisfies(installed, range, { includePrerelease: true })) {
      violations.push({ from, dep, range, got: installed })
    }
  }
}

const stale = exceptions.filter((e) => !used.has(e))

if (asJson) {
  // Consumed by install-peers.mjs, which needs the missing set, not prose.
  console.log(JSON.stringify({ violations, suppressed, stale }, null, 2))
  process.exit(violations.length ? 1 : 0)
}

if (suppressed.length) {
  console.log(
    `[check-peers] ${suppressed.length} suppressed by peer-exceptions.json:`,
  )
  for (const s of suppressed) {
    console.log(`    ${s.from} wants ${s.dep}@"${s.range}" — not installed`)
  }
}
for (const e of stale) {
  console.log(
    `[check-peers] stale exception: ${e.from} -> ${e.peer} isn't missing here any more. ` +
      'Remove this fixture from its "seen" list in peer-exceptions.json.',
  )
}

if (violations.length === 0) {
  console.log(`[check-peers] OK — every peer satisfied in ${fixtureDir}`)
  process.exit(0)
}

const mismatched = violations.filter((v) => v.got !== null)
const missing = violations.filter((v) => v.got === null)

console.error(`[check-peers] ${violations.length} unsatisfied peer(s) in ${fixtureDir}\n`)
if (mismatched.length) {
  console.error('  Wrong version:')
  for (const v of mismatched) {
    console.error(`    ${v.from}\n      wants ${v.dep}@"${v.range}" — installed ${v.got}`)
  }
}
if (missing.length) {
  console.error(`${mismatched.length ? '\n' : ''}  Missing:`)
  for (const v of missing) {
    console.error(`    ${v.from}\n      wants ${v.dep}@"${v.range}" — not installed`)
  }
}
process.exit(1)
