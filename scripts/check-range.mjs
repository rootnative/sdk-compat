#!/usr/bin/env node
/**
 * Declared-range audit for a published package.
 *
 * The fixtures answer "does this library work on SDK N?". They cannot answer
 * "does the declared peer range promise combinations that do not exist?",
 * because every fixture pins one internally consistent SDK and an open-ended
 * range is trivially satisfied by it.
 *
 * That second question is what shipped broken. `@rootnative/inertia@0.0.10`
 * declares `react-native >=0.81.0` and `react-native-reanimated >=4.0.0`.
 * Both look fine alone. Together they are not: the newest Reanimated the
 * range admits (4.6.0) itself requires `react-native 0.83 - 0.87`, so a
 * consumer on RN 0.81 — the floor we advertise — cannot install. Verified
 * against npm, which rejects that tree with ERESOLVE.
 *
 * No install is needed to see this. For each peer P the library declares,
 * take the newest P the range admits, read P's own peers, and compare them
 * against what the library declares for the same package. Where P is stricter
 * than we are, our range over-promises.
 *
 * A range can be a union, with one part for each supported runtime:
 * `~4.7.0 || ~4.8.0`. The check then reads each part on its own. The newest
 * P of each part must accept the floor of one part of the other range, and
 * the floor of each part must have a P that accepts it. So Reanimated
 * `~4.7.0 || ~4.8.0` with Worklets `~0.13.0 || ~0.14.0` passes, and
 * Reanimated `>=4.7.0 <4.9.0` with Worklets `>=0.13.0 <0.15.0` fails: its
 * one floor, 0.13.0, doesn't install with Reanimated 4.8.
 *
 * A candidate can take a package of its own release as a peer: `components`
 * takes `@rootnative/core`. Before the release, npm has only the old version
 * of that package, with the old ranges. Give its tarball with `--sibling`:
 * when the peer range admits the version of the tarball, the check reads the
 * peers of the tarball in place of the newest version on npm.
 *
 * Usage: node scripts/check-range.mjs [--sibling <tarball>]... <name>@<version> [...]
 * Exit 0 when every declared range is internally consistent, 1 otherwise. A
 * spec that can't be checked, because npm fails or a peer has no version, is
 * a failure too.
 */

import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import semver from 'semver'

const specs = []
const siblingPaths = []
for (let i = 2; i < process.argv.length; i += 1) {
  if (process.argv[i] === '--sibling') siblingPaths.push(process.argv[++i])
  else specs.push(process.argv[i])
}
if (specs.length === 0 || siblingPaths.includes(undefined)) {
  console.error(
    'usage: check-range.mjs [--sibling <tarball>]... <name>@<version> [...]',
  )
  process.exit(1)
}

/** With `--json`, npm writes the reason of a failure to stdout. */
const npmFailure = (error) => {
  try {
    return JSON.parse(error.stdout).error.summary
  } catch {
    return error.message
  }
}

/**
 * Null means that npm answered and the field is empty: a package with no
 * peers. No answer throws, so it can't read as "no peers" and pass.
 */
const npm = (args) => {
  let out
  try {
    out = execFileSync('npm', [...args, '--json'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    })
  } catch (error) {
    throw new Error(`npm ${args.join(' ')}: ${npmFailure(error)}`)
  }
  return out.trim() ? JSON.parse(out) : null
}

/**
 * A pre-release gate has nothing published to query, so a spec may also be a
 * local `.tgz` from `npm pack` or an unpacked package directory. Peers then
 * come from the manifest on disk. Only the package under audit can be local;
 * its peers are always resolved from the registry.
 */
const isLocal = (spec) =>
  spec.endsWith('.tgz') || spec.startsWith('.') || spec.startsWith('/')

const localManifest = (spec) => {
  if (statSync(spec).isDirectory()) {
    return JSON.parse(readFileSync(join(spec, 'package.json'), 'utf8'))
  }
  const dir = mkdtempSync(join(tmpdir(), 'compat-'))
  execFileSync('tar', ['-xzf', spec, '-C', dir, 'package/package.json'], {
    stdio: 'ignore',
  })
  return JSON.parse(readFileSync(join(dir, 'package', 'package.json'), 'utf8'))
}

const peersOf = (spec) =>
  (isLocal(spec)
    ? localManifest(spec).peerDependencies
    : npm(['view', spec, 'peerDependencies'])) ?? {}

/**
 * Newest version of `name` that `range` admits.
 *
 * Capped at the `latest` dist-tag on purpose. npm publishes untagged
 * placeholders — `react-native@1000.0.0` is real, and satisfies `>=0.81.0` —
 * which would otherwise dominate every comparison and report noise. `latest`
 * is what a consumer resolving fresh actually receives.
 */
const stableVersions = new Map()
const newestSatisfying = (name, range) => {
  if (!stableVersions.has(name)) {
    const latest = npm(['view', name, 'dist-tags'])?.latest
    stableVersions.set(
      name,
      (npm(['view', name, 'versions']) ?? []).filter(
        (v) => !semver.prerelease(v) && (!latest || semver.lte(v, latest)),
      ),
    )
  }
  return semver.maxSatisfying(stableVersions.get(name), range)
}

/** The parts of a union range: `~4.7.0 || ~4.8.0` gives two. */
const partsOf = (range) =>
  range
    .split('||')
    .map((part) => part.trim())
    .filter(Boolean)

const floorOf = (range) => semver.minVersion(range)?.version

// The packages that release with the candidate, by name.
const siblings = new Map()
for (const path of siblingPaths) {
  if (!isLocal(path) || !existsSync(path)) {
    console.error(`no such sibling tarball or folder: ${path}`)
    process.exit(1)
  }
  const manifest = localManifest(path)
  siblings.set(manifest.name, manifest)
}

/** Prints the audit of one spec. True when its ranges are consistent. */
const audit = (spec) => {
  const declared = peersOf(spec)
  const label = isLocal(spec)
    ? `${localManifest(spec).name}@${localManifest(spec).version}`
    : spec
  console.log(`\n${label}${isLocal(spec) ? `  (local: ${spec})` : ''}`)

  if (Object.keys(declared).length === 0) {
    console.log('  no peerDependencies')
    return true
  }
  for (const [dep, range] of Object.entries(declared)) {
    console.log(`  declares ${dep} "${range}"`)
  }

  const problems = []
  let unchecked = 0

  for (const [dep, range] of Object.entries(declared)) {
    if (range === '*') continue

    // The newest choice of each part, and what it demands of the other peers
    // that we also declare.
    const choices = []
    const unresolved = []
    for (const part of partsOf(range)) {
      const sibling = siblings.get(dep)
      if (sibling && semver.satisfies(sibling.version, part)) {
        choices.push({
          part,
          newest: `${sibling.version} (sibling tarball)`,
          peers: sibling.peerDependencies ?? {},
        })
        continue
      }
      const newest = newestSatisfying(dep, part)
      if (newest)
        choices.push({ part, newest, peers: peersOf(`${dep}@${newest}`) })
      else unresolved.push(part)
    }
    if (choices.length === 0) {
      throw new Error(
        `${dep} "${range}" admits no stable version up to \`latest\` on npm`,
      )
    }
    // One part can be ahead of `latest`: the runtime of a beta SDK.
    for (const part of unresolved) {
      console.log(
        `  unchecked ${dep} "${part}": no stable version up to \`latest\` on npm`,
      )
      unchecked += 1
    }

    const subs = new Set(choices.flatMap((c) => Object.keys(c.peers)))
    for (const sub of subs) {
      const ours = declared[sub]
      if (!ours || ours === '*') continue
      const floors = partsOf(ours)
        .map((part) => ({ part, floor: floorOf(part) }))
        .filter((f) => f.floor)
      const demands = (choice) => {
        const subRange = choice.peers[sub]
        return subRange && subRange !== '*' ? subRange : null
      }

      // A floor is a version that we advertise as supported. If the newest
      // choice of a part rejects each floor, that part installs with none of
      // the versions that we advertise.
      for (const choice of choices) {
        const subRange = demands(choice)
        if (!subRange) continue
        if (!floors.some((f) => semver.satisfies(f.floor, subRange))) {
          const { floor } = floors[0]
          problems.push({
            dep,
            depRange: choice.part,
            newest: choice.newest,
            sub,
            subRange,
            ours,
            floor,
          })
        }
      }

      // And each floor needs one choice that accepts it. A floor that each
      // choice rejects is a version that no consumer can install with.
      for (const { part, floor } of floors) {
        const rejects = choices.filter(
          (c) => demands(c) && !semver.satisfies(floor, demands(c)),
        )
        if (rejects.length < choices.length) continue
        const first = rejects[0]
        const known = problems.some(
          (p) => p.dep === dep && p.sub === sub && p.floor === floor,
        )
        if (!known) {
          problems.push({
            dep,
            depRange: first.part,
            newest: first.newest,
            sub,
            subRange: demands(first),
            ours: part,
            floor,
          })
        }
      }
    }
  }

  if (problems.length === 0) {
    console.log(
      unchecked === 0
        ? '  OK — declared ranges are internally consistent'
        : `  OK, except ${unchecked} unchecked part(s) — the other ranges are internally consistent`,
    )
    return true
  }

  console.log(`\n  ${problems.length} over-promise(s):`)
  for (const p of problems) {
    console.log(
      `\n    ${p.sub} "${p.ours}" advertises ${p.sub} ${p.floor} as supported.\n` +
        `    But ${p.dep} "${p.depRange}" admits ${p.dep}@${p.newest}, which requires\n` +
        `    ${p.sub} "${p.subRange}" — excluding ${p.floor}.\n` +
        `    A consumer on ${p.sub} ${p.floor} cannot install ${label}.`,
    )
  }
  return false
}

let failed = false
for (const spec of specs) {
  try {
    if (!audit(spec)) failed = true
  } catch (error) {
    failed = true
    console.log(`\n  NOT CHECKED — ${spec}: ${error.message}`)
  }
}

process.exit(failed ? 1 : 0)
